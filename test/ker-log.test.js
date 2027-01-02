// SPDX-License-Identifier: GPL-3.0-or-later
// Offline test of ker-log 1.11.0 and the KER Log app's control client, on a POSIX box:
// fake SOME/IP (fixtures/fake-someip.js), fake grabber, a fake "USB stick" folder, a fake /var/opt.
//
//   node test/ker-log.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { KerLogControl } = require('../app/ker_log/src/control.js');

const ROOT = path.join(__dirname, '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kerlog-'));
const stick = path.join(T, 'usb');
const sys = path.join(T, 'sys');
['usb/ker-drive-log/logs', 'usb/mgu-export', 'sys/var/opt/ker-ambient/log', 'sys/var/opt/ker-cluster', 'sys/etc'].forEach((d) => fs.mkdirSync(path.join(T, d), { recursive: true }));
fs.writeFileSync(path.join(stick, 'ker-drive-log/logs/old.jsonl'), 'old');
fs.writeFileSync(path.join(stick, 'keep-me.txt'), 'not ours');
fs.writeFileSync(path.join(sys, 'var/opt/ker-ambient/log/ambient.log'), 'ambient log\n');
fs.writeFileSync(path.join(sys, 'var/opt/ker-cluster/status.txt'), 'cluster status\n');
fs.writeFileSync(path.join(sys, 'etc/os-release'), 'NAME=test\n');
const mounts = path.join(T, 'mounts');
fs.writeFileSync(mounts, '');   // no stick at first
const ctlPath = path.join(T, 'ctl', 'ctl.sock');

const env = Object.assign({}, process.env, {
    KER_LOG_ROOT: path.join(T, 'car'), KER_LOG_MOUNTS: mounts, KER_LOG_CTL: ctlPath, KER_LOG_SYS: sys,
    KER_LOG_SOMEIP: path.join(__dirname, 'fixtures', 'fake-someip.js'), KER_LOG_CATALOG: path.join(__dirname, 'fixtures', 'catalog.json'),
    KER_LOG_GRABBER: path.join(__dirname, 'fixtures', 'fake-grabber.sh'),
    KER_LOG_DIAG_FAKE: '1', FAKE_STOP_FILE: path.join(T, 'stop'), KER_LOG_DIAG_FIRST: '53248', KER_LOG_DIAG_LAST: '53263', KER_LOG_DIAG_IDLE: '200', KER_LOG_DIAG_GAP: '1', KER_LOG_CENTER_FIRST: '300', KER_LOG_CENTER_EVERY: '60000', KER_LOG_CENTER_GUIDE: '700', KER_LOG_USB_FIRST: '600000' });
const child = spawn(process.execPath, [path.join(ROOT, 'native', 'ker-log', 'ker-log.js')], { env: env, stdio: ['ignore', 'inherit', 'inherit'] });
const c = new KerLogControl({ ctlPath: ctlPath, retryMs: 200 });
const until = (fn, ms, what) => new Promise((res, rej) => {
    const t0 = Date.now();
    const tick = () => { let ok = false; try { ok = fn(); } catch (e) {} if (ok) res(); else if (Date.now() - t0 > ms) rej(new Error('timeout: ' + what)); else setTimeout(tick, 50); };
    tick();
});
const logLines = () => fs.readdirSync(path.join(T, 'car', 'logs')).map((n) => fs.readFileSync(path.join(T, 'car', 'logs', n), 'utf8'))
    .join('').split('\n').filter(Boolean).map((l) => JSON.parse(l));

(async () => {
    // offline texts
    const off = new KerLogControl({ ctlPath: path.join(T, 'none.sock') });
    assert.ok(/연결 중/.test(off.recordText()));
    off.ctl.link = 'absent';
    assert.ok(/꺼져 있음/.test(off.recordText()));
    assert.strictEqual(off.canRun(), false);

    c.open();
    await until(() => c.connected(), 5000, 'connect');
    assert.ok(/기록 중/.test(c.recordText()), c.recordText());
    assert.ok(/USB 없음/.test(c.usbText()));
    assert.strictEqual(c.canRun(), false);

    // signals: counters dropped, so the belt is written twice (first value, then the buckle change), not five times
    await until(() => fs.readdirSync(path.join(T, 'car', 'logs')).length && logLines().filter((l) => l.k === 'v' && l.s === 'Belt.StatusBeltContactSeatOccupying').length === 2, 8000, 'belt lines');
    await new Promise((r) => setTimeout(r, 2500));
    const L = logLines();
    const belt = L.filter((l) => l.s === 'Belt.StatusBeltContactSeatOccupying');
    assert.strictEqual(belt.length, 2, 'belt written once per real change');
    assert.ok(!('cRCStatusBeltContactSeatOccupying' in belt[0].v) && !('aliveCounterStatusBeltContactSeatOccupying' in belt[0].v), 'counters dropped');
    assert.strictEqual(L.filter((l) => l.s === 'Light.Indicators').length, 3);
    const sp = L.filter((l) => l.s === 'Speed.vehicleSpeed');
    assert.strictEqual(sp.length, 2, 'speed: 0 then 640 (the alive counter alone is no change)');
    assert.ok(L.filter((l) => l.k === 'v' && l.spd !== undefined).every((l) => typeof l.spd === 'number'), 'spd is a number');
    assert.ok(L.some((l) => l.k === 'n' && /LCA: service 53253/.test(l.v)), 'LCA asked for');
    // 1.1.0: assist interfaces found in the catalog and recorded whole; 'all' adds the unlisted names
    assert.ok(L.some((l) => l.k === 'n' && /assist candidates: X\.LaneKeepingAssistant/.test(l.v)), 'assist interface found');
    assert.ok(L.some((l) => l.s === 'X.LaneKeepingAssistant.statusLaneKeeping'), 'assist interface recorded');
    assert.ok(L.some((l) => l.s === 'Lane.LaneMarkings'), 'whole interface: unlisted name recorded');
    assert.ok(L.some((l) => l.k === 'n' && /object candidates: Obj\.KeepDistanceObjectsLegacy/.test(l.v)), 'object list found');
    assert.ok(L.some((l) => l.s === 'Obj.KeepDistanceObjectsLegacy.objects'), 'object list recorded');
    assert.ok(L.some((l) => l.s === 'Cam.DasVideo.dasVideoState'), 'camera service: notified value recorded');
    // 1.4.0: front camera object list trimmed, side lists left out, file parts numbered -01
    const op = L.filter((l) => l.s === 'Obj.ObjectRecognitionFrontCamera.ObjectPosition');
    assert.strictEqual(op.length, 1, 'header counter / timestamp alone is no change');
    assert.deepStrictEqual(op[0].v, { numberOfObjects: 1, objectPositionInfo: [{ positionX: 30.15, positionY: 3.85 }] }, 'only filled slots, rounded');
    assert.ok(!L.some((l) => /StandardDeviation|Probability|ObjectMovement$/.test(l.s || '')), 'side lists not recorded');
    assert.ok(fs.readdirSync(path.join(T, 'car', 'logs')).every((n) => /-\d\d\.jsonl$/.test(n)), 'parts numbered -01');
    // 1.5.0: ACC search - whole interface by its name, ACC names in another interface and in a listed one
    assert.ok(L.some((l) => l.k === 'n' && /acc candidates: .*Speed\(cruiseControlSetSpeed\).*Acc\.CruiseControlDisplay.*Acc\.Misc\(desiredSpeedACC\)/.test(l.v)), 'acc candidates noted');
    assert.deepStrictEqual(L.filter((l) => l.s === 'Acc.CruiseControlDisplay.statusSetSpeed').map((l) => l.v.setSpeed), [100, 110], 'whole: set speed changes');
    assert.strictEqual(L.filter((l) => l.s === 'Acc.CruiseControlDisplay.bigPicture').length, 1, 'big value slowed to one line every 10 s');
    assert.ok(L.some((l) => l.s === 'Acc.Misc.desiredSpeedACC') && !L.some((l) => l.s === 'Acc.Misc.other'), 'names: only the ACC name');
    assert.ok(L.some((l) => l.s === 'Speed.cruiseControlSetSpeed'), 'ACC name added to a listed interface');
    assert.ok(L.some((l) => l.k === 'avail' && l.s === 'Acc.CruiseControlDisplay'), 'whole: availability recorded');
    assert.ok(L.some((l) => l.k === 'avail' && l.s === 'Cam.ICAM2'), 'camera service without notified names: availability recorded');

    // 1.6.0: ACC decode - raw kept on every real change (counters dropped), decoded line only on change
    assert.strictEqual(L.filter((l) => l.s === 'FASuS.displayDriverAssistenceSystemLongitudinalGuidance').length, 2, 'raw: off, then on');
    const st = L.filter((l) => l.s === 'ACC.state').map((l) => l.v);
    assert.strictEqual(st.length, 2, 'ACC.state written once per change');
    assert.deepStrictEqual([st[0].on, st[0].set, st[0].gap], [false, null, null], 'off: 4095 / 15 = not filled');
    assert.deepStrictEqual([st[1].on, st[1].fn, st[1].set, st[1].gap, st[1].isa, st[1].gapMode], [true, 'XCC_AKTIV', 110, 3, 'ISA_NICHT_AKTIV', 'ADAPTIVE_ABSTANDSSTUFEN'], 'on: numbers decoded');
    const sg = L.filter((l) => l.s === 'ACC.suggest');
    assert.ok(sg.length === 1 && sg[0].v.offer === 'RAISE' && sg[0].v.limit === '_120', 'speed offer decoded');
    await until(() => c.status.acc && c.status.acc.n === 3, 5000, 'acc status');
    assert.ok(c.status.acc.fasusG2 === 3, 'group 2 counted');
    assert.ok(/^ACC 켜짐 설정 110 거리 3 · ▲제안$/.test(c.accText.call({ status: { acc: Object.assign({}, c.status.acc, { hud: { up: true, n: 0 } }) } })), 'FASuS state while the HUD sends nothing');
    // 1.8.0: ACC as the HUD shows it - a line per ACC change, not per speed change; the raw value at most every 5 s
    const ha = L.filter((l) => l.s === 'ACC.hud').map((l) => [l.v.state, l.v.set, l.v.bars]);
    assert.deepStrictEqual(ha, [['off', null, 0], ['on', 110, 2], ['on', null, 2], ['on', 120, 3], ['standby', null, 0]], 'ACC.hud changes');
    assert.strictEqual(L.filter((l) => l.s === 'DDS.functionalLibraryData').length, 1, 'raw slowed');
    assert.ok(L.some((l) => l.k === 'n' && /^DDS2: not in the catalog$/.test(l.v)), 'DDS2 is not taken for DDS');
    assert.deepStrictEqual([c.status.acc.hud.state, c.status.acc.hud.set, c.status.acc.hud.src], ['standby', 120, 'DDS'], 'set speed kept while waiting');
    assert.ok(/^ACC\(HUD\) 대기 설정 120 막대 0 · HUD설정 2/.test(c.signalsText()), c.signalsText());
    assert.ok(/^ACC 신호 없음 \(HUD 값 0, 그룹2 0\)$/.test(c.accText.call({ status: { acc: { n: 0, fasusUp: true, fasusG2: 0, hud: { up: true, n: 0 } } } })), 'nothing came');
    // 1.8.0: the HUD menu - only what changed, with the bits
    assert.deepStrictEqual(L.filter((l) => l.s === 'HUD.change').map((l) => l.v), [
        { 'configurationHUD.displayCheckbox': { was: 143363, now: 139267, on: [], off: [12] } }, { mode: { was: 'INDIVIDUAL', now: 'BERUHIGTER_MODUS' } }], 'HUD.change');
    assert.ok(/^ACC 신호 없음 \(그룹2 0\)/.test(new KerLogControl({ ctlPath: 'x' }).accText.call({ status: { acc: { n: 0, fasusUp: true, fasusG2: 0 } } })), 'no group 2 text');

    // 1.9.0: guidance - BMW's service and a searched one, places left out; the fake phone map guides, so screens come every 700 ms, not 60 s
    assert.strictEqual(L.filter((l) => l.s === 'Nav.nextIntersection').length, 1, 'next turn recorded once per change');
    assert.ok(L.some((l) => l.s === 'Nav.conclusiveDart') && L.some((l) => l.s === 'Nav.RouteHelper.laneInfo'), 'guidance recorded');
    assert.deepStrictEqual(L.filter((l) => l.s === 'AA.projectedGuidanceActive').map((l) => l.v), [false, true], 'AA guidance flag');
    assert.ok(!L.some((l) => JSON.stringify(l).indexOf('secret') >= 0 || /Speech|RouteHelper\.other/.test(l.s || '')), 'places, speech and the rest not recorded');

    // 1.10.0: each traffic light by itself: first seen and changed at once, the place alone not within 0.5 s, gone once
    assert.deepStrictEqual(L.filter((l) => l.s === 'TLight.light').map((l) => l.v && [l.v.id, l.v.color, l.v.x]), [[7, 0, 60], [9, 2, 61], [9, 0, 61], null], 'traffic lights');
    assert.deepStrictEqual(L.find((l) => l.s === 'TLight.light').v, { id: 7, color: 0, arrow: 0, dir: 0, status: 1, q: 2, x: 60, y: 3, z: 5 }, 'place and quality kept');
    assert.ok(['TSR.TrafficSignRecognition', 'Wiper.rainSensorWiperSpeed', 'TPMS.statusTyrePressure'].every((n) => L.some((l) => l.s === n)), 'limit, rain, tyres recorded');
    assert.deepStrictEqual(L.filter((l) => /^Pos\./.test(l.s || '') && l.k === 'v').map((l) => l.v), [{ fix: 'FIX_3D', position: true }], 'the position arrives, but is not written');
    assert.ok(!/37\.12|127\.12/.test(JSON.stringify(L)), 'no position anywhere in the log');

    // 1.11.0: the stock views' content, a Map in the car: written out, without places
    const vc = L.filter((l) => l.s === 'Nav.GuidanceEventList.viewsChanged').map((l) => l.v.content.viewsContent['IC.RB.Main'].eventsInView);
    assert.deepStrictEqual(vc.map((e) => [e[0].intersection.direction, e[0].intersection.formattedDistance.rawDistance, e[0].intersection.description.elements[0].text]), [['RIGHT', 300, '도봉로'], ['RIGHT', 290, '도봉로']]);

    // centre screen: off by default (1.4.1), the app's button turns it on and it is kept
    await new Promise((r) => setTimeout(r, 1500));
    assert.strictEqual(c.status.centerOn, false);
    assert.strictEqual((c.status.center || {}).n, 0, 'no screens while off');
    assert.ok(/꺼짐/.test(c.screensText()), c.screensText());
    assert.ok(/켜기/.test(c.screenButtonText()), c.screenButtonText());
    c.centerToggle();
    await until(() => c.status.centerOn === true, 5000, 'centre on');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(T, 'car', 'settings.json'), 'utf8')), { centerOn: true });
    assert.ok(/끄기/.test(c.screenButtonText()), c.screenButtonText());
    // centre screen JPEGs
    await until(() => (c.status.center || {}).n >= 2, 15000, 'two screens');
    const jpgs = fs.readdirSync(path.join(T, 'car', 'center')).filter((n) => /\.jpg$/.test(n));
    const j = fs.readFileSync(path.join(T, 'car', 'center', jpgs[0]));
    assert.ok(j[0] === 0xff && j[1] === 0xd8 && j[j.length - 2] === 0xff && j[j.length - 1] === 0xd9, 'a JPEG');
    assert.ok(/센터 화면 [2-9]/.test(c.screensText()), c.screensText());

    // 1.7.0: the check by the app's button, then its file goes to the stick with the next copy
    assert.ok(/모듈 점검/.test(c.diagText()) && /켜기/.test(c.watchText()));
    c.diagCheck();
    await until(() => c.status.diag.result, 5000, 'refused while moving');
    assert.ok(/움직이는 중/.test(c.status.diag.result.text) && !c.diagJob(), c.status.diag.result.text);
    fs.writeFileSync(path.join(T, 'stop'), '');
    await new Promise((r) => setTimeout(r, 400));
    c.diagCheck();
    await until(() => c.diagJob() === 'check', 5000, 'check runs');
    assert.ok(/멈추기/.test(c.diagText()));
    await until(() => c.connected() && !c.diagJob() && c.status.diag.result, 90000, 'check ends');
    assert.ok(c.status.diag.result.ok && c.status.diag.finished && c.status.diag.watchable === 1, JSON.stringify(c.status.diag));
    assert.ok(/모듈 점검 끝/.test(c.lastText()), c.lastText());

    // plug in the stick
    fs.writeFileSync(mounts, '/dev/sda1 ' + stick + ' vfat rw,relatime 0 0\n');
    await until(() => c.hasUsb(), 5000, 'usb seen');
    assert.ok(/옛 폴더 2개/.test(c.usbText()), c.usbText());
    assert.ok(c.canRun());

    c.copy();
    await until(() => c.status.last && c.status.last.what === 'copy' && !c.busy(), 10000, 'copy done');
    assert.ok(c.status.last.ok, c.status.last.text);
    assert.ok(/완료/.test(c.lastText()), c.lastText());
    const base = path.join(stick, 'ker-log');
    assert.ok(fs.readdirSync(path.join(base, 'logs')).length >= 1);
    assert.ok(fs.readdirSync(path.join(base, 'center')).length >= 2);
    assert.strictEqual(fs.readFileSync(path.join(base, 'apps/ambient/ambient.log'), 'utf8'), 'ambient log\n');
    assert.ok(fs.existsSync(path.join(base, 'apps/cluster/status.txt')));
    assert.ok(JSON.parse(fs.readFileSync(path.join(base, 'diag/diag-scan.json'), 'utf8')).scan['60'].found.D001 === '09');
    assert.ok(/ker-log 1\.11\.0/.test(fs.readFileSync(path.join(base, 'status.txt'), 'utf8')));

    // 1.4.0: a log the car has dropped stays on the stick
    fs.writeFileSync(path.join(base, 'logs', 'drive-19990101-000000-01.jsonl'), '{}\n');
    // mirror: a screen the car no longer has disappears from the stick too
    fs.writeFileSync(path.join(base, 'center', 'scr-19990101-000000.jpg'), 'stale');
    c.copy();
    await until(() => !c.busy() && c.status.last.agoSec === 0 && !fs.existsSync(path.join(base, 'center', 'scr-19990101-000000.jpg')), 10000, 'stale removed');
    assert.ok(fs.existsSync(path.join(base, 'logs', 'drive-19990101-000000-01.jsonl')), 'old log kept on the stick');

    // remove old folders: first press only arms
    c.cleanOld();
    assert.ok(/한 번 더/.test(c.cleanText()));
    assert.ok(fs.existsSync(path.join(stick, 'ker-drive-log')));
    c.cleanOld();
    await until(() => c.status.last && c.status.last.what === 'clean' && !c.busy(), 10000, 'clean done');
    assert.ok(!fs.existsSync(path.join(stick, 'ker-drive-log')) && !fs.existsSync(path.join(stick, 'mgu-export')), 'old folders gone');
    assert.ok(fs.existsSync(path.join(stick, 'keep-me.txt')), 'other files untouched');
    assert.ok(/없음/.test(c.cleanText()));

    // full export (camprobe fails without a car, quickly)
    c.full();
    await until(() => c.status.last && c.status.last.what === 'full' && !c.busy(), 60000, 'full done');
    assert.ok(c.status.last.ok, c.status.last.text);
    const info = path.join(base, 'car-info');
    const accCat = fs.readFileSync(path.join(info, 'acc-catalog.txt'), 'utf8');
    assert.ok(/de\.bmw\.dass\.CruiseControlDisplay .*whole, tag Acc\.CruiseControlDisplay, up/.test(accCat), accCat);
    assert.ok(/statusSetSpeed  field\+notify  \d+\/2  \{"setSpeed":110\}/.test(accCat), accCat);
    assert.ok(/setSpeed  method/.test(accCat) && /accMode  field$/m.test(accCat) && /getAccState  method/.test(accCat), accCat);
    assert.ok(!/LaneKeepingAssistant/.test(accCat), 'no unrelated interface');
    assert.ok(/^ACC\(HUD\) 대기/.test(c.signalsText()), c.signalsText());
    assert.ok(/DisplayDataServer .*tag DDS, up/.test(accCat), accCat);
    ['camera-probe.json', 'diagnostics.txt', 'hmi-files.txt', 'os-release.txt', 'journal/ker-log.txt'].forEach((f) => assert.ok(fs.existsSync(path.join(info, f)), f));

    console.log('ker-log test: all OK');
    console.log('  page:', [c.recordText(), c.screensText(), c.signalsText(), c.usbText(), c.lastText()].join(' | '));
    c.close(); child.kill('SIGTERM');
    process.exit(0);
})().catch((e) => { console.error('FAIL', e && e.stack || e); child.kill('SIGKILL'); process.exit(1); });
