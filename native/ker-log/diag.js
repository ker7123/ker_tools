// SPDX-License-Identifier: GPL-3.0-or-later
// ker-log 1.7.0: diagnostic READS, only after the app's button. Two jobs:
//  check  parked in P: which control units the car has, xDrive's state and front-axle torque, and which identifiers
//         D000-DFFF the units that may know ACC's set speed / distance (and the xDrive units) answer.
//  watch  while driving: the instrument cluster's (KOMBI 0x60) identifiers of the last check, one request every 0.7 s,
//         changes logged - to find the set speed and distance step. Only the display unit: never the radar, the
//         assistance or the brake units while the car moves.
// allowed() is the only way out: service 0x22 (ReadDataByIdentifier) and nothing else - no session change, no write,
// no routine, no reset, no fault clearing.
// Facts: unit addresses and xDrive identifiers from cauliflowermossgrape/idrive7-apps (MIT; ecus.js, xdrive.js: DSC 0x29
// DBE1 = xDrive on 1 / off 0; transfer case LMV 0x19 DB32 = front-axle torque actual s16, qualifier, requested s16,
// qualifier, Nm = raw / 4; measured there on a G01 X3 M40i and others). Not checked on this car yet.
'use strict';
const fs = require('fs'), path = require('path');
const { Tasu, hexs } = require('./tasu');

const IFACE = 'com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu';
const INST = 'SystemFunctionsInternalTasuInst1';
const ALL = 0xDF;
const NAMES = { 0x01: 'ACSM airbag', 0x06: 'ICAM cameras', 0x08: 'SRR corner radar', 0x10: 'BDC gateway', 0x12: 'DME engine', 0x18: 'EGS gearbox',
    0x19: 'LMV transfer case (xDrive)', 0x20: 'SRR corner radar', 0x21: 'FRR front radar', 0x23: 'SAS assist', 0x28: 'SRR corner radar', 0x29: 'DSC brakes',
    0x2A: 'SRR corner radar', 0x2C: 'USS park sensors', 0x30: 'EPS steering', 0x38: 'VTG xDrive', 0x39: 'VIP / brake booster', 0x40: 'BDC body', 0x5D: 'KAFAS camera',
    0x5E: 'GWS gear selector', 0x60: 'KOMBI cluster', 0x61: 'ATM telematics', 0x63: 'head unit', 0x64: 'PDC parking', 0x76: 'VDP dampers' };
const KOMBI = 0x60;
const SCAN_UNITS = [KOMBI, 0x23, 0x21, 0x5D, 0x19, 0x29];       // the likeliest first: a stopped check still has them
const FIRST = +process.env.KER_LOG_DIAG_FIRST || 0xD000, LAST = +process.env.KER_LOG_DIAG_LAST || 0xDFFF;
const MANY = 8, GAP_MS = +process.env.KER_LOG_DIAG_GAP || 30, TIMEOUT_MS = 1500, SILENT_MAX = 5;
const WATCH_GAP_MS = +process.env.KER_LOG_DIAG_WATCH_GAP || 700, WATCH_MAX_MS = 20 * 60000, WATCH_LINE_MS = 1000;
const FUNCTIONAL_IDLE_MS = +process.env.KER_LOG_DIAG_IDLE || 4000;
const XDRIVE = [[0x29, 0xF150], [0x29, 0xDBE1], [0x39, 0xF150], [0x39, 0xDB44], [0x19, 0xF150], [0x19, 0xDB31], [0x19, 0xDB32]];

const h2 = (n) => (n < 16 ? '0' : '') + n.toString(16).toUpperCase();
const h4 = (n) => h2(n >> 8) + h2(n & 255);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function allowed(target, sid, data) {
    if (sid !== 0x22 || !Array.isArray(data) || data.length < 2 || data.length > 2 * MANY || data.length % 2) return false;
    if (!data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) return false;
    return target !== ALL || (data.length === 2 && data[0] === 0xF1 && data[1] === 0x50);       // to all units: only "who are you"
}
function torque(u) {   // 62 DB 32 <actual s16> <qualifier u16> <requested s16> <qualifier u16>
    if (!u || u.length < 11) return null;
    const s = (i) => { const v = u[i] << 8 | u[i + 1]; return (v > 32767 ? v - 65536 : v) / 4; };
    return { actualNm: s(3), requestedNm: s(7), off: (u[10] & 0xC0) === 0xC0 };
}

// o: { dir, log(s), line(name, value), connect() -> Promise<link>, parked() -> '' or the reason why not, changed() }
class Diag {
    constructor(o) {
        this.o = o; this.tasu = null; this.job = null; this.stopped = false; this.text = ''; this.result = null;
        this.file = path.join(o.dir, 'diag-scan.json');
        try { this.scan = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { this.scan = null; }
    }
    status() { return { job: this.job, text: this.text, result: this.result, watchable: this.watchList().length, finished: !!(this.scan && this.scan.finished),
        resultAgoMs: this.result ? Date.now() - this.result.at : null }; }
    say(s) { this.text = s; this.o.changed(); }
    async link() {
        if (this.tasu) return;
        this.say('진단 연결 중');
        this.tasu = new Tasu(await this.o.connect(), (s) => this.o.log('diag: ' + s));
        this.tasu.setMaxListeners(50);
    }
    async read(target, dids, ms) {
        const data = [].concat.apply([], dids.map((d) => [d >> 8, d & 255]));
        if (!allowed(target, 0x22, data)) throw new Error('not a read');
        for (let i = 0; ; i++) {
            const r = await this.tasu.request(target, 0x22, data, ms || TIMEOUT_MS);
            await sleep(GAP_MS);
            if (r.uds && r.uds[0] === 0x7F && r.uds[2] === 0x21 && i < 3 && !this.stopped) { await sleep(1000); continue; }   // busy
            return r.uds;
        }
    }
    async units() {   // 22 F1 50 to all: address -> index
        const data = [0xF1, 0x50], got = {};
        if (!allowed(ALL, 0x22, data)) throw new Error('not a read');
        let last = Date.now(); const t0 = last;
        const on = (f) => { if (f.uds[0] === 0x62 && f.uds[1] === 0xF1 && f.uds[2] === 0x50) got[f.ecu] = hexs(f.uds.slice(3, 6)).replace(/ /g, ''); else if (f.uds[0] === 0x7F && !(f.ecu in got)) got[f.ecu] = ''; last = Date.now(); };
        this.tasu.on('frame', on);
        try { await this.tasu._send(ALL, 0x22, data); while (Date.now() - last < FUNCTIONAL_IDLE_MS && Date.now() - t0 < 25000) await sleep(100); }
        finally { this.tasu.removeListener('frame', on); }
        return got;
    }
    save() { try { fs.mkdirSync(this.o.dir); } catch (e) {} const t = this.file + '.tmp'; fs.writeFileSync(t, JSON.stringify(this.scan, null, 1) + '\n'); fs.renameSync(t, this.file); }
    gate() { const why = this.o.parked(); if (why) { this.stopped = true; this.why = why; } return !this.stopped; }

    async run(job, fn) {
        if (this.job) return;
        this.job = job; this.stopped = false; this.why = ''; this.result = null; this.o.changed();
        let ok = true, text;
        try { await this.link(); text = await fn(); }
        catch (e) { ok = false; text = '실패: ' + (e && e.message || e); }
        this.job = null; this.text = ''; this.result = { at: Date.now(), what: job, ok: ok, text: text };
        this.o.log('diag ' + job + ' ' + (ok ? 'ended' : 'failed') + ': ' + text); this.o.changed();
    }
    stop() { if (this.job) { this.stopped = true; this.say('멈추는 중'); } }

    check() {
        const why = this.o.parked();
        if (why) { this.result = { at: Date.now(), what: 'check', ok: false, text: why }; this.o.changed(); return; }
        this.run('check', () => this._check());
    }
    async _check() {
        const go = this.scan && !this.scan.finished && this.scan.first === FIRST && this.scan.last === LAST ? this.scan : null;   // a stopped one goes on
        const s = this.scan = go || { v: 1, at: new Date().toISOString(), first: FIRST, last: LAST, units: {}, scan: {}, finished: false };
        this.say('모듈 목록 읽는 중');
        const u = await this.units();
        Object.keys(u).forEach((a) => { s.units[h2(+a)] = { index: u[a], name: NAMES[a] || '' }; });
        this.o.log('diag units: ' + Object.keys(s.units).sort().map((a) => a + (s.units[a].index ? ':' + s.units[a].index : '')).join(' '));
        this.say('xDrive 읽는 중');
        s.xdrive = {};
        for (const x of XDRIVE) { if (!this.gate()) break; const r = await this.read(x[0], [x[1]]); s.xdrive[h2(x[0]) + '.' + h4(x[1])] = r ? hexs(r) : null; }
        const tq = s.xdrive['19.DB32'], st = s.xdrive['29.DBE1'];
        s.xdriveRead = { torque: tq ? torque(tq.split(' ').map((x) => parseInt(x, 16))) : null, dsc: st && /^62/.test(st) ? (parseInt(st.split(' ')[3], 16) ? 'on' : 'off') : null };
        this.o.log('diag xDrive: ' + JSON.stringify(s.xdrive) + ' ' + JSON.stringify(s.xdriveRead)); this.save();
        const n = LAST - FIRST + 1;
        for (let k = 0; k < SCAN_UNITS.length && this.gate(); k++) {
            const t = SCAN_UNITS[k], key = h2(t), e = s.scan[key] || (s.scan[key] = { next: FIRST, found: {}, refused: {}, done: false });
            if (e.done) continue;
            const id = await this.read(t, [0xF150]);
            if (!id) { e.done = true; e.note = 'no answer'; this.save(); continue; }
            // does it take several identifiers at once? (one it has and one it has not: a positive answer)
            const two = await this.read(t, [0xF150, 0xFEFE]);
            const many = !!(two && two[0] === 0x62); e.many = many;
            let silent = 0, saved = Date.now();
            while (e.next <= LAST && this.gate()) {
                const list = []; for (let i = 0; i < (many ? MANY : 1) && e.next + i <= LAST; i++) list.push(e.next + i);
                this.say((NAMES[t] || key).split(' ')[0] + ' 읽는 중 ' + Math.floor((e.next - FIRST) / n * 100) + '% (' + (k + 1) + '/' + SCAN_UNITS.length + ') 찾은 값 ' + Object.keys(e.found).length + '개');
                const r = await this.read(t, list);
                if (!r) { if (++silent >= SILENT_MAX) { e.note = 'stopped answering at ' + h4(e.next); break; } if (silent < 2) continue; }   // once more, then on
                else {
                    silent = 0;
                    if (list.length === 1) this.keep(e, list[0], r);
                    else if (r[0] === 0x62 || r[2] !== 0x31) for (const d of list) { if (!this.gate()) break; const q = await this.read(t, [d]); if (q) this.keep(e, d, q); }
                    if (this.stopped) break;
                }
                e.next += list.length;
                if (Date.now() - saved > 15000) { this.save(); saved = Date.now(); }
            }
            if (e.next > LAST || e.note) e.done = true;
            this.save();
        }
        s.finished = SCAN_UNITS.every((t) => s.scan[h2(t)] && s.scan[h2(t)].done);
        if (s.finished) s.ended = new Date().toISOString();
        this.save();
        const found = Object.keys(s.scan).map((k) => k + ' ' + Object.keys(s.scan[k].found).length).join(', ');
        const x = s.xdriveRead, xt = x.torque ? ', xDrive ' + (x.torque.off ? '꺼짐' : '켜짐') + ' 앞축 ' + x.torque.actualNm + ' Nm' : x.dsc ? ', xDrive ' + (x.dsc === 'on' ? '켜짐' : '꺼짐') : ', xDrive 응답 없음';
        return '모듈 ' + Object.keys(s.units).length + '개' + xt + ', 읽을 수 있는 값 ' + found + (s.finished ? '' : ' - 중단됨' + (this.why ? ' (' + this.why + ')' : '') + ', 다시 누르면 이어서');
    }
    keep(e, did, r) {
        if (r[0] === 0x62) e.found[h4(did)] = hexs(r.slice(3));
        else if (r[0] === 0x7F && r[2] !== 0x31) e.refused[h4(did)] = h2(r[2]);
    }

    watchList() {
        const e = this.scan && this.scan.scan && this.scan.scan[h2(KOMBI)];
        return e ? Object.keys(e.found).filter((d) => { const n = e.found[d].split(' ').length; return e.found[d] && n <= 16; }).map((d) => parseInt(d, 16)) : [];
    }
    watch(on) {
        if (!on) { if (this.job === 'watch') this.stop(); return; }
        const list = this.watchList();
        if (!list.length) { this.result = { at: Date.now(), what: 'watch', ok: false, text: '먼저 P단에서 모듈 점검을 해 주세요' }; this.o.changed(); return; }
        this.run('watch', async () => {
            const last = {}, lineAt = {}, t0 = Date.now(); let changes = 0, silent = 0;
            for (let i = 0; !this.stopped && Date.now() - t0 < WATCH_MAX_MS; i = (i + 1) % list.length) {
                const d = list[i], r = await this.read(KOMBI, [d]);
                if (!r) { if (++silent >= 20) return '계기판 모듈이 응답하지 않아 멈춤, 바뀐 값 ' + changes + '번'; }
                else {
                    silent = 0;
                    const v = r[0] === 0x62 ? hexs(r.slice(3)) : null;
                    if (v !== null && v !== last[d] && Date.now() - (lineAt[d] || 0) >= WATCH_LINE_MS) {
                        if (last[d] !== undefined) changes++;
                        last[d] = v; lineAt[d] = Date.now(); this.o.line('Diag.60.' + h4(d), v);
                    }
                }
                this.say('ACC 값 추적 중 ' + Math.floor((Date.now() - t0) / 60000) + '분, ' + list.length + '개 중 바뀐 값 ' + changes + '번');
                await sleep(WATCH_GAP_MS);
            }
            return list.length + '개 확인, 바뀐 값 ' + changes + '번';
        });
    }
}
module.exports = { Diag, allowed, torque, IFACE, INST, SCAN_UNITS };
