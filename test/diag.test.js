// SPDX-License-Identifier: GPL-3.0-or-later
// ker-log 1.7.0 diagnostic reads against a made-up car: only reads leave, only in P, stop and go on, watch the cluster.
'use strict';
process.env.KER_LOG_DIAG_FIRST = String(0xDB00); process.env.KER_LOG_DIAG_LAST = String(0xDBFF);
process.env.KER_LOG_DIAG_GAP = '1'; process.env.KER_LOG_DIAG_WATCH_GAP = '5'; process.env.KER_LOG_DIAG_IDLE = '150';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { Diag, allowed, torque } = require('../native/ker-log/diag.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms) => { const t = Date.now(); while (!f()) { if (Date.now() - t > (ms || 20000)) throw new Error('timeout: ' + what); await sleep(10); } };
let set = 100;
const CAR = {   // address -> { did: bytes }; many: takes several at once
    0x60: { many: true, 0xF150: [0x0F, 0x26, 0x10], 0xDB10: () => [0, set], 0xDB11: [1, 2, 3], 0xDB90: new Array(40).fill(7) },
    0x29: { many: true, 0xF150: [0x0F, 0x28, 0x50], 0xDBE1: [1] },
    0x19: { many: false, 0xF150: [0x0F, 0x29, 0xE0], 0xDB31: [0, 0x20], 0xDB32: [0x00, 0x9E, 0x00, 0x20, 0x01, 0x00, 0x00, 0x20] },
    0x23: { many: true, 0xF150: [1, 2, 3], 0xDB05: 0x22 }                      // DB05: refused, conditions not correct
};
const sent = [];
function fakeLink() {
    let on = null;
    const reply = (ecu, u) => setTimeout(() => on({ udsResponse: Buffer.from([0, 0, 0, 0, 0, 0, ecu, 0, 0].concat(u)), errorCode: 'NO_ERROR' }), 2);
    return { onEvent: (n, f) => { on = f; return Promise.resolve(); },
        call: (m, p) => {
            const d = Array.from(p.udsData); sent.push({ t: p.targetAddress, sid: p.serviceID, d: d });
            if (p.targetAddress === 0xDF) { Object.keys(CAR).forEach((a) => reply(+a, [0x62, 0xF1, 0x50].concat(CAR[a][0xF150]))); return Promise.resolve({ TasuErrorEnum: 'NO_ERROR' }); }
            const c = CAR[p.targetAddress]; if (!c) return Promise.resolve({ TasuErrorEnum: 'NO_ERROR' });
            if (d.length > 2 && !c.many) { reply(p.targetAddress, [0x7F, 0x22, 0x13]); return Promise.resolve({ TasuErrorEnum: 'NO_ERROR' }); }
            let out = []; let nrc = 0x31;
            for (let i = 0; i < d.length; i += 2) { let v = c[d[i] << 8 | d[i + 1]]; if (typeof v === 'function') v = v(); if (typeof v === 'number') nrc = v; else if (v) out = out.concat([d[i], d[i + 1]], v); }
            reply(p.targetAddress, out.length ? [0x62].concat(out) : [0x7F, 0x22, nrc]);
            return Promise.resolve({ TasuErrorEnum: 'NO_ERROR' });
        } };
}
(async () => {
    // only reads
    assert(allowed(0x29, 0x22, [0xDB, 0xE1]) && allowed(0xDF, 0x22, [0xF1, 0x50]));
    [[0x29, 0x2E, [0xDB, 0xE1, 0]], [0x29, 0x10, [3]], [0x29, 0x11, [1]], [0x29, 0x14, [255, 255, 255]], [0x29, 0x2F, [1, 2, 3, 4]], [0x29, 0x31, [1, 2, 3]], [0x29, 0x3E, [0x80]],
        [0x29, 0x22, [0xDB, 0xE1, 0]], [0xDF, 0x22, [0xDB, 0xE1]], [0x29, 0x22, new Array(18).fill(1)]].forEach((x) => assert(!allowed(x[0], x[1], x[2]), 'must be refused: ' + JSON.stringify(x)));
    assert.deepStrictEqual(torque([0x62, 0xDB, 0x32, 0x00, 0x9E, 0x00, 0x20, 0xFF, 0xFC, 0x00, 0xE8]), { actualNm: 39.5, requestedNm: -1, off: true });

    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kerdiag-')), 'diag'), lines = [];
    let why = 'P단에서만';
    const make = () => new Diag({ dir: dir, log: () => {}, line: (n, v) => lines.push([n, v]), connect: () => Promise.resolve(fakeLink()), parked: () => why, changed: () => {} });
    let g = make();
    g.check(); assert.strictEqual(g.job, null); assert(!g.status().result.ok && !sent.length, 'nothing sent outside P');
    g.watch(true); assert(/먼저/.test(g.status().result.text) && !sent.length, 'no watch before a check');
    why = '';
    g.check(); await until(() => /KOMBI/.test(g.text) && g.scan.scan['60'] && Object.keys(g.scan.scan['60'].found).length >= 1, 'scan started');
    why = 'P단에서만'; await until(() => !g.job, 'ends when P is left');
    assert(!g.scan.finished && /이어서/.test(g.status().result.text), g.status().result.text);
    const n = sent.length; await sleep(100); assert.strictEqual(sent.length, n, 'silent afterwards');
    // a new start of the service goes on where it was
    why = ''; g = make(); const at = g.scan.scan['60'].next; assert(at > 0xDB00); g.check(); await until(() => !g.job, 'finished', 60000);
    assert(!sent.slice(n).some((x) => x.t === 0x60 && x.d[0] === 0xDB && x.d[1] < (at & 255) - 8), 'went on, not again');
    const s = JSON.parse(fs.readFileSync(path.join(dir, 'diag-scan.json'), 'utf8'));
    assert(s.finished); assert.deepStrictEqual(Object.keys(s.units).sort(), ['19', '23', '29', '60']);
    assert.deepStrictEqual(s.xdriveRead, { torque: { actualNm: 39.5, requestedNm: 64, off: false }, dsc: 'on' });
    assert.deepStrictEqual(s.scan['60'].found, { DB10: '00 64', DB11: '01 02 03', DB90: new Array(40).fill('07').join(' ') });
    assert.deepStrictEqual(s.scan['29'].found, { DBE1: '01' }, 'not the first of its group');
    assert.deepStrictEqual(Object.keys(s.scan['19'].found), ['DB31', 'DB32'], 'one at a time where several are refused');
    assert.deepStrictEqual(s.scan['23'].refused, { DB05: '22' }); assert.strictEqual(s.scan['5D'].note, 'no answer');
    console.log('  ' + g.status().result.text);
    // watch: the cluster only, its short values only, changes written
    const m = sent.length; why = 'driving'; g.watch(true); await until(() => lines.length >= 2, 'first values');
    set = 110; await until(() => lines.some((l) => l[0] === 'Diag.60.DB10' && l[1] === '00 6E'), 'set speed change seen');
    g.watch(false); await until(() => !g.job, 'watch off');
    assert(sent.slice(m).every((x) => x.t === 0x60 && x.sid === 0x22), 'only the cluster while driving');
    assert(!lines.some((l) => l[0] === 'Diag.60.DB90'));
    assert(sent.every((x) => x.sid === 0x22), 'nothing but reads ever');
    console.log('diag test: all OK (' + sent.length + ' requests, all reads)'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
