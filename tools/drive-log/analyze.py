#!/usr/bin/env python3
"""
analyze.py - turns what ker-log (1.0.0) copied to the USB stick into something to read.

    python3 tools/drive-log/analyze.py <ker-log folder> [-o out] [--order bgra|rgba] [--no-png]

Input: the stick's ker-log/ folder (logs/*.jsonl, center/scr-<UTC time>.jpg). The old ker-drive-logger layout
(ker-drive-log/: *.jsonl, caps/*.raw.gz, center/*.raw.gz) works too: anything found under the folder is used.

Output (in -o, default <folder>/analysis):
  report.md     sessions, every signal (changes, distinct values), key moments (the car's own state changes:
                drive mode, gear, Auto Hold, assist / ACC state, coasting, turn signals, stops), test segments
                split at stops of 10 s or more (or at hazard presses, if any were used as separators),
                turn signal rhythm, periodic signals (blink phase candidates), lane change warning events,
                unknown / missing names, USB copies
  timeline.csv  every value change: session, t (s), wall clock, speed, signal, value
  png/caps, png/center   the pictures (old raw RGBA -> PNG, channel order --order; ker-log JPEGs are copied)
  gallery.html  the pictures in time order with the signal changes just before each one

Needs Python 3.8+ and Pillow (only for PNG).
"""
import argparse
import collections
import csv
import datetime as dt
import gzip
import html
import json
import os
import re
import statistics
import sys

KNOWN_DIMS = [(1920, 720), (1920, 480), (1280, 480), (1088, 480), (800, 480), (1920, 1080), (1280, 720)]
HAZARD_SIG = 'Light.Indicators'
BLINK_MIN, BLINK_MAX = 0.25, 1.5   # s: a plausible half period of a turn signal flash


# ------------------------------------------------------------------ reading
class Session:
    def __init__(self, name):
        self.name = name
        self.wall0 = None        # datetime at t = 0
        self.version = None
        self.events = []         # dicts as logged, plus 'ts' (s since start)
        self.files = []

    def wall(self, ts):
        return (self.wall0 + dt.timedelta(seconds=ts)) if self.wall0 else None


def session_key(path):
    m = re.match(r'drive-(\d{8}-\d{6})', os.path.basename(path))
    return m.group(1) if m else os.path.basename(path)


def read_logs(root):
    paths = sorted(os.path.join(d, f) for d, _, fs in os.walk(root) for f in fs if f.endswith('.jsonl'))
    sessions = collections.OrderedDict()
    bad = 0
    for p in paths:
        s = sessions.setdefault(session_key(p), Session(session_key(p)))
        s.files.append(os.path.basename(p))
        with open(p, encoding='utf-8', errors='replace') as fh:
            for raw in fh:
                raw = raw.strip()
                if not raw:
                    continue
                try:
                    o = json.loads(raw)
                except ValueError:
                    bad += 1          # a line cut by a power-off
                    continue
                o['ts'] = (o.get('t') or 0) / 1000.0
                if o.get('k') == 'start':
                    s.version = o.get('v')
                    try:
                        w = dt.datetime.fromisoformat(str(o.get('wall', '')).replace('Z', '+00:00'))
                        s.wall0 = (w - dt.timedelta(seconds=o['ts'])).astimezone(dt.timezone(dt.timedelta(hours=9)))
                    except ValueError:
                        pass
                s.events.append(o)
    for s in sessions.values():
        s.events.sort(key=lambda e: e['ts'])
    return sessions, bad


# ------------------------------------------------------------------ values
def vstr(v, n=80):
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False, separators=(',', ':'))
    return s if len(s) <= n else s[:n - 1] + '…'


def as_bytes(v):
    """A value as a byte list when it is hex (the logger writes buffers as hex), else None."""
    if isinstance(v, str) and re.fullmatch(r'(?:[0-9a-fA-F]{2})+', v):
        return [int(v[i:i + 2], 16) for i in range(0, len(v), 2)]
    if isinstance(v, dict) and len(v) == 1:
        return as_bytes(next(iter(v.values())))
    return None


def numbers(v):
    """All numbers inside a value, in order (for objects whose field names are not known yet)."""
    if isinstance(v, bool):
        return [int(v)]
    if isinstance(v, (int, float)):
        return [v]
    if isinstance(v, dict):
        return [x for k in v for x in numbers(v[k])]
    if isinstance(v, list):
        return [x for i in v for x in numbers(i)]
    b = as_bytes(v)
    return b or []


def indicator_state(v):
    """(on, side) from Light.Indicators: bytes 0 = 00 off / 01 on, 1 = 01 left, 02 right, 03 hazards (2026-12-02 probe).
    For an object of unknown shape the first two numbers are used the same way."""
    n = numbers(v)
    if len(n) >= 2:
        return int(n[0]) != 0, {1: 'left', 2: 'right', 3: 'hazards'}.get(int(n[1]), str(n[1]))
    if len(n) == 1:
        return int(n[0]) != 0, '?'
    return None, '?'


def speed_kmh(v):
    n = numbers(v)
    return n[0] if n else None


# ------------------------------------------------------------------ analysis
def signal_table(s):
    tab = collections.OrderedDict()
    for e in s.events:
        if e.get('k') != 'v':
            continue
        r = tab.setdefault(e['s'], {'n': 0, 'values': collections.Counter(), 'first': e['ts'], 'last': e['ts']})
        r['n'] += 1
        r['values'][vstr(e.get('v'), 60)] += 1
        r['last'] = e['ts']
    return tab


def hazard_marks(s):
    """Times the hazards went on (the separator between tests)."""
    out = []
    for e in s.events:
        if e.get('k') == 'v' and e.get('s') == HAZARD_SIG:
            on, side = indicator_state(e.get('v'))
            if on and side == 'hazards':
                out.append(e['ts'])
    # one press flashes many times when the value toggles with the flash: keep the first of each burst
    marks = []
    for t in out:
        if not marks or t - marks[-1] > 4.0:
            marks.append(t)
    return marks


STOP_KMH, STOP_MIN_S = 1.0, 10.0
# state signals whose every change is a moment worth listing (a test shows up as its own signal, no separator needed)
MOMENT_SIGS = [
    ('drive mode', lambda n: n.startswith('FES.statusFESVehicleDynamicSwitchHMI') or n == 'FES.statusFESDriveDynamics'),
    ('gear', lambda n: n in ('CDS.statusGearIndicator', 'VehInfo.StatusReverseGear', 'MDrive.dataDisplayGearbox')),
    ('Auto Hold', lambda n: n in ('VSM.StandStillFunction', 'VSM.displayEPBOperation')),
    ('assist state', lambda n: n in ('FASuS.statusFAS', 'FASuS.displayDriverAssistenceSystemLongitudinalGuidance')
        or n.startswith('X.') and 'status' in n.lower()),
    ('coasting', lambda n: n == 'Reset.statusCoastingIgr'),
    ('lane change warning', lambda n: n.startswith('LCA.')),
    ('PDC', lambda n: n in ('PDCFn.statusFunctionActivePDC', 'FASuS.statusPDCStatusFunction')),
    ('camera', lambda n: n.startswith('Cam.')),
    ('ACC on the HUD', lambda n: n in ('ACC.hud', 'ACC.hud2')),   # ker-log 1.8.0
    ('HUD setting', lambda n: n == 'HUD.change'),
]
# ker-log 1.5.0 ACC search: Acc.* (found in the catalog by name) plus the ACC signals recorded before
ACC_KNOWN = ('ADV.assistedDrivingViewFunctionInputIbVip', 'TSD.displayDriverAssistanceLongitudinal',
             'FASuS.displayDriverAssistenceSystemLongitudinalGuidance')
ACC_SETTING_MAX = 30   # a set speed / distance step takes few values in a drive; more = a measured value


def is_acc(n):
    return n.startswith('Acc.') or n in ACC_KNOWN or '.' in n and re.search(
        r'Cruise|SetSpeed|DesiredSpeed|TargetSpeed|DistanceLevel|DistanceStep|TimeGap|ACC(?![a-z])|Acc(?=[A-Z_0-9]|$)|^acc(?=[A-Z_0-9]|$)',
        n.split('.', 1)[1]) is not None


def acc_candidates(s, tab=None):
    """ACC search: every ACC-looking signal with its changes and distinct values; few distinct values (a setting such as the
    set speed or the distance step) first."""
    tab = tab or signal_table(s)
    out = []
    for n, r in tab.items():
        if is_acc(n):
            out.append((n, r['n'], len(r['values']), r))
    return sorted(out, key=lambda x: (not (2 <= x[2] <= ACC_SETTING_MAX), x[2], x[0]))


def stops(s):
    """(start, end) of each stop: speed at or under 1 km/h for 10 s or more (speed is logged only when it changes)."""
    sp = [(e['ts'], speed_kmh(e.get('v'))) for e in s.events if e.get('k') == 'v' and e.get('s') == 'Speed.vehicleSpeed']
    sp = [(t, v) for t, v in sp if v is not None]
    end_all = s.events[-1]['ts'] if s.events else 0.0
    out, start = [], None
    for t, v in sp:
        if v <= STOP_KMH and start is None:
            start = t
        elif v > STOP_KMH and start is not None:
            if t - start >= STOP_MIN_S:
                out.append((start, t))
            start = None
    if start is not None and end_all - start >= STOP_MIN_S:
        out.append((start, end_all))
    return out


def key_moments(s):
    """The car's own state changes in time order, with the speed at that moment: each test of the drive
    (mode change, ACC on/off, lane keeping on/off, Auto Hold ...) shows up here by itself."""
    out, spd, last = [], None, {}
    acc_set = {n for n, k, d, r in acc_candidates(s) if d <= ACC_SETTING_MAX}   # ACC signals that act like a setting
    for e in s.events:
        if e.get('k') == 'avail' and str(e.get('s', '')).startswith('Cam.'):   # a camera service came up / went away
            out.append((e['ts'], 'camera', e['s'] + ' (service)', 'available' if e.get('v') else 'gone', spd))
            continue
        if e.get('k') != 'v':
            continue
        n = e['s']
        if n == 'Speed.vehicleSpeed':
            spd = speed_kmh(e.get('v'))
            continue
        kind = next((k for k, f in MOMENT_SIGS if f(n)), None) or ('ACC' if n in acc_set else None)
        if not kind:
            continue
        v = vstr(e.get('v'), 60)
        if last.get(n) == v:
            continue
        last[n] = v
        out.append((e['ts'], kind, n, v, spd))
    for ep in turn_rhythm(s):                 # one line per blink episode, not per flash
        if ep['side'] != 'off':
            out.append((ep['start'], 'turn signal', HAZARD_SIG, f"{ep['side']} {ep['end'] - ep['start']:.0f} s", None))
    for a, b in stops(s):
        out.append((a, 'stop', 'Speed.vehicleSpeed', f'stopped {b - a:.0f} s', 0))
    return sorted(out, key=lambda x: x[0])


def segments(s, marks):
    edges = [0.0] + marks + [s.events[-1]['ts'] + 1 if s.events else 0.0]
    segs = []
    for i in range(len(edges) - 1):
        a, b = edges[i], edges[i + 1]
        ch = collections.Counter()
        for e in s.events:
            if e.get('k') != 'v' or not (a <= e['ts'] < b) or e.get('s') == 'Speed.vehicleSpeed':
                continue
            if e.get('s') == HAZARD_SIG:
                on, side = indicator_state(e.get('v'))
                if on and side != 'hazards':
                    ch['turn signal ' + side] += 1     # presses inside the test, not the separator itself
                continue
            ch[e['s']] += 1
        segs.append((i + 1, a, b, ch))
    return segs


def intervals(times):
    return [round(b - a, 3) for a, b in zip(times, times[1:])]


def periodic_signals(s):
    """Signals that change in a steady rhythm of a flash (each gap 0.25-1.5 s, at least 6 in a row):
    the candidates for the turn signal flash phase."""
    by = collections.defaultdict(list)
    for e in s.events:
        if e.get('k') == 'v':
            by[e['s']].append(e['ts'])
    found = []
    for name, ts in by.items():
        gaps = intervals(ts)
        best, run = [], []
        for g in gaps:
            if BLINK_MIN <= g <= BLINK_MAX and (not run or abs(g - statistics.median(run)) < 0.12):
                run.append(g)
            else:
                best = run if len(run) > len(best) else best
                run = [g] if BLINK_MIN <= g <= BLINK_MAX else []
        best = run if len(run) > len(best) else best
        if len(best) >= 6:
            found.append((name, len(best), statistics.median(best), min(best), max(best)))
    return sorted(found, key=lambda x: -x[1])


def turn_rhythm(s):
    """Turn signal / hazard episodes: Light.Indicators changes grouped where they are less than 2 s apart.
    2 changes = sent on/off only; many changes ~0.3-0.8 s apart = the value follows the flash."""
    evs = [e for e in s.events if e.get('k') == 'v' and e.get('s') == HAZARD_SIG]
    groups = []
    for e in evs:
        # same episode: less than 2 s since the last change, or the last change said on (an off follows later)
        if groups and (e['ts'] - groups[-1][-1]['ts'] <= 2.0 or indicator_state(groups[-1][-1].get('v'))[0]):
            groups[-1].append(e)
        else:
            groups.append([e])
    out = []
    for g in groups:
        times = [e['ts'] for e in g]
        sides = collections.Counter(indicator_state(e.get('v'))[1] for e in g if indicator_state(e.get('v'))[0])
        out.append({'start': times[0], 'end': times[-1], 'changes': len(g), 'gaps': intervals(times),
                    'side': sides.most_common(1)[0][0] if sides else 'off', 'values': [vstr(e.get('v'), 30) for e in g]})
    return out


def lca_events(s):
    out, spd, ind = [], None, '-'
    for e in s.events:
        if e.get('k') != 'v':
            continue
        if e['s'] == 'Speed.vehicleSpeed':
            spd = speed_kmh(e.get('v'))
        elif e['s'] == HAZARD_SIG:
            on, side = indicator_state(e.get('v'))
            ind = side if on else '-'
        elif e['s'].startswith('LCA.'):
            b = as_bytes(e.get('v'))
            out.append((e['ts'], e['s'], vstr(e.get('v'), 50), ' '.join('%02x' % x for x in b) if b else '', spd, ind))
    return out


# ------------------------------------------------------------------ pictures
def guess_dims(size, hint):
    m = re.match(r'(\d+)x(\d+)', str(hint or ''))
    if m and int(m.group(1)) * int(m.group(2)) * 4 == size:
        return int(m.group(1)), int(m.group(2))
    for w, h in KNOWN_DIMS:
        if w * h * 4 == size:
            return w, h
    if size % (1920 * 4) == 0:
        return 1920, size // (1920 * 4)
    return None


def to_png(src, dst, order, hint=None):
    from PIL import Image
    raw = gzip.open(src).read()
    d = guess_dims(len(raw), hint)
    if not d:
        return None
    img = Image.frombuffer('RGBA', d, raw, 'raw', 'BGRA' if order == 'bgra' else 'RGBA', 0, 1)
    img.convert('RGB').save(dst, optimize=False)
    return d


def pictures(root, out, order, do_png, sessions=None):
    import shutil
    pics = []
    for d, _, fs in os.walk(root):
        if os.path.abspath(d).startswith(os.path.abspath(out)):
            continue
        for f in sorted(fs):
            if f.endswith('.jpg') and f.startswith('scr-'):
                # ker-log 1.0.0: scr-<UTC wall time>.jpg -> the session it falls in, seconds since that session's start
                m = re.match(r'scr-(\d{8}-\d{6})\.jpg$', f)
                if not m:
                    continue
                wall = dt.datetime.strptime(m.group(1), '%Y%m%d-%H%M%S').replace(tzinfo=dt.timezone.utc)
                key, ts = '?', 0
                for k, s in (sessions or {}).items():
                    if s.wall0 and s.wall0 <= wall:
                        key, ts = k, int((wall - s.wall0).total_seconds())
                pic = {'file': f, 'kind': 'center', 'session': key, 'ts': ts, 'why': '', 'png': None, 'dims': None}
                if do_png:
                    os.makedirs(os.path.join(out, 'png', 'center'), exist_ok=True)
                    rel = os.path.join('png', 'center', f)
                    shutil.copyfile(os.path.join(d, f), os.path.join(out, rel))
                    pic['png'], pic['dims'] = rel, 'jpg'
                pics.append(pic)
                continue
            if not f.endswith('.raw.gz'):
                continue
            kind = 'center' if f.startswith('scr-') else 'caps'
            m = re.match(r'(?:cap|scr)-(\d{8}-\d{6})-(\d{6})(?:-([^.]+))?', f)
            pic = {'file': f, 'kind': kind, 'session': m.group(1) if m else '?', 'ts': int(m.group(2)) if m else 0,
                   'why': (m.group(3) if m and m.group(3) else ''), 'png': None, 'dims': None}
            if do_png:
                os.makedirs(os.path.join(out, 'png', kind), exist_ok=True)
                png = os.path.join('png', kind, f[:-len('.raw.gz')] + '.png')
                try:
                    pic['dims'] = to_png(os.path.join(d, f), os.path.join(out, png), order)
                    pic['png'] = png if pic['dims'] else None
                except (OSError, ValueError) as e:
                    pic['error'] = str(e)
            pics.append(pic)
    return sorted(pics, key=lambda p: (p['session'], p['ts'], p['kind']))


def gallery(path, pics, sessions):
    rows = []
    for p in pics:
        s = sessions.get(p['session'])
        near = []
        if s:
            near = [e for e in s.events if e.get('k') == 'v' and p['ts'] - 3 <= e['ts'] <= p['ts'] + 0.5
                    and e['s'] != 'Speed.vehicleSpeed'][-8:]
        wall = s.wall(p['ts']).strftime('%H:%M:%S') if s and s.wall0 else ''
        img = f'<img src="{html.escape(p["png"])}" loading="lazy">' if p['png'] else '<i>no picture</i>'
        sig = ''.join(f'<li>{e["ts"]:.1f}s {html.escape(e["s"])} = {html.escape(vstr(e.get("v"), 60))}</li>' for e in near)
        rows.append(f'<section><h3>{p["kind"]} · {p["session"]} · {p["ts"]} s {wall} · {html.escape(p["why"])}</h3>'
                    f'{img}<ul>{sig}</ul></section>')
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write('<!DOCTYPE html><meta charset="utf-8"><title>Drive log pictures</title>'
                 '<style>body{font:14px sans-serif;background:#111;color:#ddd;margin:16px}img{max-width:100%;border:1px solid #333}'
                 'section{margin-bottom:28px}h3{font-size:14px;color:#8cf}ul{margin:4px 0;color:#aaa}</style>'
                 + ''.join(rows))


# ------------------------------------------------------------------ report
def write_timeline(path, sessions):
    with open(path, 'w', newline='', encoding='utf-8') as fh:
        w = csv.writer(fh)
        w.writerow(['session', 't_s', 'wall', 'speed', 'kind', 'signal', 'value'])
        for s in sessions.values():
            for e in s.events:
                if e.get('k') in ('v', 'up', 'avail', 'n', 'usb', 'cap', 'scr', 'start', 'stop'):
                    wall = s.wall(e['ts']).strftime('%H:%M:%S.%f')[:-3] if s.wall0 else ''
                    w.writerow([s.name, f'{e["ts"]:.3f}', wall, e.get('spd', ''), e.get('k'), e.get('s'), vstr(e.get('v'), 400)])


def report(sessions, bad, pics, args):
    L = ['# Drive log analysis', '']
    L.append(f'Folder: `{args.folder}` · sessions: {len(sessions)} · broken lines skipped: {bad} · pictures: '
             f'{sum(p["kind"] == "caps" for p in pics)} cluster, {sum(p["kind"] == "center" for p in pics)} centre')
    for s in sessions.values():
        dur = s.events[-1]['ts'] if s.events else 0
        L += ['', f'## Session {s.name} (logger {s.version or "?"}, {dur / 60:.1f} min'
              + (f', start {s.wall0.strftime("%Y-%m-%d %H:%M")} KST' if s.wall0 else '') + ')', '']
        ups = [f'{e["s"]} ({e.get("v")})' for e in s.events if e.get('k') == 'up']
        notes = [vstr(e.get('v'), 200) for e in s.events if e.get('k') == 'n']
        L.append('Services reached: ' + (', '.join(ups) or 'none'))
        miss = [n for n in notes if 'not in description' in n or 'not in the catalog' in n]
        if miss:
            L += ['', 'Names the car does not have:'] + [f'- {m}' for m in miss]
        other = [n for n in notes if n not in miss]
        if other:
            L += ['', 'Notes:'] + [f'- {n}' for n in other[:30]]

        tab = signal_table(s)
        L += ['', '### Signals (changes logged)', '', '| signal | changes | first s | last s | values (count) |', '|---|---|---|---|---|']
        for name, r in tab.items():
            vals = '; '.join(f'`{v}` ×{c}' for v, c in r['values'].most_common(6))
            more = f' (+{len(r["values"]) - 6} more)' if len(r['values']) > 6 else ''
            L.append(f'| {name} | {r["n"]} | {r["first"]:.1f} | {r["last"]:.1f} | {vals}{more} |')

        km = key_moments(s)
        L += ['', f'### Key moments ({len(km)})', '',
              'The car\'s own state changes; match them with the test order of the drive (no separator needed).', '']
        if km:
            L += ['| t s | clock | moment | signal | value | km/h |', '|---|---|---|---|---|---|']
            for t, kind, n, v, sp in km[:400]:
                wall = s.wall(t).strftime('%H:%M:%S') if s.wall0 else ''
                L.append(f'| {t:.1f} | {wall} | {kind} | {n} | `{v}` | {"" if sp is None else round(sp)} |')
        else:
            L.append('- none')

        marks = hazard_marks(s)
        if marks:
            how = f'{len(marks)} hazard presses'
        else:
            marks = [b for a, b in stops(s)]      # a new test starts when the car moves off again
            how = f'{len(marks)} stops of {STOP_MIN_S:.0f} s or more (no hazard presses)'
        L += ['', f'### Test segments (split at {how})', '']
        for i, a, b, ch in segments(s, marks):
            top = ', '.join(f'{k} ×{c}' for k, c in ch.most_common(10)) or 'nothing changed'
            wall = f' ({s.wall(a).strftime("%H:%M:%S")})' if s.wall0 else ''
            L.append(f'- **{i}**: {a:.1f}–{b:.1f} s{wall}: {top}')

        L += ['', '### Turn signal episodes (Light.Indicators)', '',
              '2 changes per episode = sent on/off only; many changes ~0.3–0.8 s apart = the value follows the flash.', '']
        for ep in turn_rhythm(s):
            g = ep['gaps']
            med = f', median gap {statistics.median(g):.3f} s' if g else ''
            L.append(f'- {ep["start"]:.1f}–{ep["end"]:.1f} s {ep["side"]}: {ep["changes"]} changes{med}; values {", ".join(ep["values"][:6])}'
                     + (' …' if len(ep['values']) > 6 else ''))
        per = periodic_signals(s)
        L += ['', '### Periodic signals (flash phase candidates)', '']
        if per:
            L += [f'- {n}: {k} steady gaps, median {m:.3f} s (min {lo:.3f}, max {hi:.3f}) → full flash ≈ {2 * m:.2f} s'
                  for n, k, m, lo, hi in per]
        else:
            L.append('- none: no logged signal changes in a steady 0.25–1.5 s rhythm')

        acc = acc_candidates(s, tab)
        L += ['', f'### ACC search ({len(acc)} signals)', '',
              f'Set speed / distance step candidates: signals with 2–{ACC_SETTING_MAX} distinct values come first '
              '(their changes are also in Key moments as `ACC`); match them with the +/- and distance button presses.', '']
        if acc:
            L += ['| signal | changes | distinct | values (count) |', '|---|---|---|---|']
            for n, k, d, r in acc[:80]:
                vals = '; '.join(f'`{v}` ×{c}' for v, c in r['values'].most_common(8))
                L.append(f'| {n} | {k} | {d} | {vals}{" …" if d > 8 else ""} |')
        else:
            L.append('- none logged (ker-log 1.5.0 or later records the catalog\'s ACC-looking services; see `acc candidates:` in Notes)')

        dec = [e for e in s.events if e.get('k') == 'v' and e.get('s') in ('ACC.state', 'ACC.suggest')]
        L += ['', f'### ACC decoded ({len(dec)} changes, ker-log 1.6.0)', '',
              'FASuS longitudinal guidance turned into on / set speed / distance step (raw units, not yet checked against the HUD), '
              'and the HUD speed offer. Match `set` with the +/- presses and `gap` with the distance button.', '']
        if dec:
            dec_ids = {id(e) for e in dec}
            L += ['| t s | speed | what | on | function | set | gap | offer / limit |', '|---|---|---|---|---|---|---|---|']
            spd = None
            for e in s.events:
                if e.get('k') == 'v' and e.get('s') == 'Speed.vehicleSpeed':
                    spd = speed_kmh(e.get('v'))
                if id(e) not in dec_ids:
                    continue
                v = e.get('v') or {}
                sp = '' if spd is None else f'{spd:.0f}'
                if e['s'] == 'ACC.state':
                    L.append(f'| {e["ts"]:.1f} | {sp} | state | {v.get("on")} | {v.get("fn")} | {v.get("set")} | {v.get("gap")} | |')
                else:
                    L.append(f'| {e["ts"]:.1f} | {sp} | offer | | | | | {v.get("offer")} / {v.get("limit")} |')
        else:
            grp = [e for e in s.events if e.get('k') == 'n' and e.get('s') == 'FASuS groups']
            L.append('- none logged' + (f' (FASuS per event group, last: {vstr(grp[-1].get("v"), 80)})' if grp else ''))

        # ker-log 1.8.0: ACC as the HUD shows it, and the HUD menu's settings
        hud = [e for e in s.events if e.get('k') == 'v' and e.get('s') in ('ACC.hud', 'ACC.hud2')]
        L += ['', f'### ACC on the HUD ({len(hud)} changes, ker-log 1.8.0)', '',
              'DisplayDataServer: compare `set` and `bars` with the stock HUD (set speed, distance step).', '']
        if hud:
            cols = ('state', 'set', 'bars', 'sym', 'car', 'barsColor', 'limiter', 'wheel', 'hands')
            L += ['| t s | source | ' + ' | '.join(cols) + ' |', '|---' * (len(cols) + 2) + '|']
            for e in hud[:300]:
                v = e.get('v') or {}
                L.append(f'| {e["ts"]:.1f} | {e["s"]} | ' + ' | '.join('' if v.get(c) is None else str(v.get(c)) for c in cols) + ' |')
        else:
            L.append('- none logged')
        sel = [e for e in s.events if e.get('k') == 'v' and e.get('s') == 'HUD.change']
        L += ['', f'### HUD menu changes ({len(sel)}, ker-log 1.8.0)', '']
        if sel:
            L += ['| t s | field | was | now | bits on | bits off |', '|---|---|---|---|---|---|']
            for e in sel[:200]:
                for k, c in (e.get('v') or {}).items():
                    L.append(f'| {e["ts"]:.1f} | {k} | {c.get("was")} | {c.get("now")} | {c.get("on", "")} | {c.get("off", "")} |')
        else:
            L.append('- none logged')

        lca = lca_events(s)
        L += ['', f'### Lane change warning ({len(lca)} changes)', '']
        if lca:
            L += ['| t s | signal | value | bytes | speed | turn signal |', '|---|---|---|---|---|---|']
            L += [f'| {t:.1f} | {n} | `{v}` | {b} | {sp if sp is not None else ""} | {ind} |' for t, n, v, b, sp, ind in lca[:200]]
        else:
            L.append('- none logged' + (' (service not reached)' if not any(e.get('k') == 'up' and e.get('s') == 'LCA' for e in s.events) else ''))

        usb = [f'{e["ts"]:.0f} s {e.get("why", "")}: {e.get("v")}' for e in s.events if e.get('k') == 'usb']
        if usb:
            L += ['', '### USB copies', ''] + [f'- {u}' for u in usb]
        caps = [e for e in s.events if e.get('k') in ('cap', 'scr') and not str(e.get('s', '')).startswith(('cap-', 'scr-'))]
        if caps:
            L += ['', '### Capture notes', ''] + [f'- {e["k"]} {e["s"]}: {vstr(e.get("v"), 200)}' for e in caps[:20]]
    return '\n'.join(L) + '\n'


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('folder')
    ap.add_argument('-o', '--out')
    ap.add_argument('--order', choices=['bgra', 'rgba'], default='bgra')
    ap.add_argument('--no-png', action='store_true')
    args = ap.parse_args()
    out = args.out or os.path.join(args.folder, 'analysis')
    os.makedirs(out, exist_ok=True)
    sessions, bad = read_logs(args.folder)
    if not sessions:
        sys.exit(f'no drive-*.jsonl under {args.folder}')
    pics = pictures(args.folder, out, args.order, not args.no_png, sessions)
    with open(os.path.join(out, 'report.md'), 'w', encoding='utf-8') as fh:
        fh.write(report(sessions, bad, pics, args))
    write_timeline(os.path.join(out, 'timeline.csv'), sessions)
    gallery(os.path.join(out, 'gallery.html'), pics, sessions)
    print(f'{len(sessions)} sessions, {len(pics)} pictures -> {out}/report.md, timeline.csv, gallery.html')


if __name__ == '__main__':
    main()
