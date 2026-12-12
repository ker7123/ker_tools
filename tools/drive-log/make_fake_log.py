#!/usr/bin/env python3
"""
make_fake_log.py - a made-up ker-drive-log/ folder to test analyze.py (no car needed).

    python3 tools/drive-log/make_fake_log.py <out folder>

What it pretends happened (one 3-minute session): drive at 30-60 km/h; hazards (separator); left turn signal
whose Indicators value follows the flash every 0.33 s; hazards; right turn signal sent as on/off only;
hazards; drive mode Comfort -> Sport -> Eco; a lane change warning, stage 1 then 2 with the left signal;
two cluster captures and three centre screens (1920x720 RGBA, BGRA order like winston-grabber).
"""
import gzip
import json
import os
import sys

out = sys.argv[1] if len(sys.argv) > 1 else 'fake-ker-drive-log'
for d in ('logs', 'caps', 'center'):
    os.makedirs(os.path.join(out, d), exist_ok=True)
lines = []


def L(t, k, s, v=None, **extra):
    o = {'t': int(t * 1000), 'k': k, 's': s}
    if v is not None:
        o['v'] = v
    o.update(extra)
    lines.append(o)


L(0, 'start', 'logger', '0.6.0', wall='2026-12-09T10:00:00.000Z')
L(0.1, 'n', 'logger', 'Light: service 21810 inst 1, 7 names, not in description: HighBeam,HighBeamAssistant,MainBeam')
L(0.2, 'n', 'logger', 'control socket /dev/shm/ker-drive-logger/ctl.sock')
for i, tag in enumerate(['Light', 'Speed', 'FES', 'LCA', 'KombiIF']):
    L(1 + i * 0.1, 'up', tag, 'direct')
for t in range(2, 180, 2):
    L(t, 'v', 'Speed.vehicleSpeed', 30 + (t % 30))


def hazards(t):
    L(t, 'v', 'Light.Indicators', '0103')
    L(t + 1.2, 'v', 'Light.Indicators', '0003')


hazards(10)
t = 20.0                               # left: the value follows the flash
for i in range(16):
    L(t + i * 0.333, 'v', 'Light.Indicators', '0101' if i % 2 == 0 else '0001')
hazards(40)
L(50, 'v', 'Light.Indicators', '0102')  # right: on / off only
L(56, 'v', 'Light.Indicators', '0002')
hazards(70)
L(80, 'v', 'FES.statusFESDriveDynamics', {'statusDriveDynamics': 3})
L(90, 'v', 'FES.statusFESDriveDynamics', {'statusDriveDynamics': 5})
L(100, 'v', 'FES.statusFESDriveDynamics', {'statusDriveDynamics': 2})
L(110, 'v', 'KombiIF.statusRangeTankStatus', {'fluidLevelFuelTank': 41, 'range': 388})
L(120, 'v', 'LCA.requestWarningSteeringWheelExteriorMirror', '01000000')
L(123, 'v', 'Light.Indicators', '0101')
L(123.4, 'v', 'LCA.requestWarningSteeringWheelExteriorMirror', '01020000')
L(126, 'v', 'Light.Indicators', '0001')
L(126.2, 'v', 'LCA.requestWarningSteeringWheelExteriorMirror', '00000000')
L(60, 'cap', 'screens', ['cluster:5529600'])
L(150, 'usb', '/run/media/sda1', 'logs 1/1, caps 2/2, screens 3/3 on USB', why='button')
L(179, 'stop', 'logger', '0.6.0', wall='2026-12-09T10:02:59.000Z')
lines.sort(key=lambda o: o['t'])
with open(os.path.join(out, 'logs', 'drive-20261209-100000.jsonl'), 'w') as fh:
    for o in lines:
        fh.write(json.dumps(o) + '\n')
    fh.write('{"t": 179500, "k": "v", "s": "cut by power')   # a line cut by switching off


def frame(r, g, b):
    W, H = 1920, 720
    row = bytearray()
    for x in range(W):
        row += bytes((b * x // W, g, r * x // W, 255))   # BGRA
    return bytes(row) * H


for name, col in [('cap-20261209-100000-000005-start5s.cluster', (200, 40, 40)),
                  ('cap-20261209-100000-000021-indicators.cluster', (240, 160, 0))]:
    with gzip.open(os.path.join(out, 'caps', name + '.raw.gz'), 'wb', compresslevel=3) as fh:
        fh.write(frame(*col))
for i, sec in enumerate([30, 40, 120]):
    with gzip.open(os.path.join(out, 'center', 'scr-20261209-100000-%06d.raw.gz' % sec), 'wb', compresslevel=3) as fh:
        fh.write(frame(40, 80 + 60 * i, 220))
print(f'fake log in {out}: {len(lines)} lines, 2 cluster + 3 centre pictures')
