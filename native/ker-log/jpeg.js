// SPDX-License-Identifier: GPL-3.0-or-later
// ker-log: a small baseline JPEG encoder (4:2:0, standard Huffman tables), plain JavaScript for the car's Node 8.
// Used as a child process so the logger never waits on it:
//   node jpeg.js <in.rgba> <width> <height> <out.jpg> [quality]
// The input is raw RGBA as winston-grabber writes it (1920x720x4 for the centre screen).
'use strict';

const ZIGZAG = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21,
    28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61,
    54, 47, 55, 62, 63];
const Q_LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14,
    17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87,
    103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const Q_CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47,
    66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99];
// Annex K tables: counts per code length 1..16, then the symbols
const DC_L_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_L_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DC_C_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_C_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_L_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_L_VALS = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14,
    0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09,
    0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a,
    0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65,
    0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88,
    0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9,
    0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca,
    0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea,
    0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];
const AC_C_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const AC_C_VALS = [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32,
    0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16,
    0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39,
    0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64,
    0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86,
    0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8,
    0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9,
    0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];

function huffTable(bits, vals) {   // symbol -> [code, length]
    const t = {};
    let code = 0, k = 0;
    for (let len = 1; len <= 16; len++) {
        for (let i = 0; i < bits[len - 1]; i++) t[vals[k++]] = [code++, len];
        code <<= 1;
    }
    return t;
}
const HT = { dcL: huffTable(DC_L_BITS, DC_L_VALS), dcC: huffTable(DC_C_BITS, DC_C_VALS),
    acL: huffTable(AC_L_BITS, AC_L_VALS), acC: huffTable(AC_C_BITS, AC_C_VALS) };

function scaledTable(base, quality) {
    const q = Math.max(1, Math.min(100, quality | 0));
    const s = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
    return base.map((v) => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100))));
}
// AAN DCT output scale folded into the divisor (natural order, like the tables above)
const AAN = [1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.5411961, 0.275899379];
function fdctDivisors(table) {
    const d = new Float64Array(64);
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) d[r * 8 + c] = 1 / (table[r * 8 + c] * AAN[r] * AAN[c] * 8);
    return d;
}

function fdct(b) {   // in place, AAN float DCT (rows then columns)
    for (let i = 0; i < 64; i += 8) dct8(b, i, 1);
    for (let i = 0; i < 8; i++) dct8(b, i, 8);
}
function dct8(d, o, s) {
    const t0 = d[o] + d[o + 7 * s], t7 = d[o] - d[o + 7 * s];
    const t1 = d[o + s] + d[o + 6 * s], t6 = d[o + s] - d[o + 6 * s];
    const t2 = d[o + 2 * s] + d[o + 5 * s], t5 = d[o + 2 * s] - d[o + 5 * s];
    const t3 = d[o + 3 * s] + d[o + 4 * s], t4 = d[o + 3 * s] - d[o + 4 * s];
    let t10 = t0 + t3; const t13 = t0 - t3; let t11 = t1 + t2; let t12 = t1 - t2;
    d[o] = t10 + t11; d[o + 4 * s] = t10 - t11;
    const z1 = (t12 + t13) * 0.707106781;
    d[o + 2 * s] = t13 + z1; d[o + 6 * s] = t13 - z1;
    t10 = t4 + t5; t11 = t5 + t6; t12 = t6 + t7;
    const z5 = (t10 - t12) * 0.382683433, z2 = 0.5411961 * t10 + z5, z4 = 1.306562965 * t12 + z5, z3 = t11 * 0.707106781;
    const z11 = t7 + z3, z13 = t7 - z3;
    d[o + 5 * s] = z13 + z2; d[o + 3 * s] = z13 - z2; d[o + s] = z11 + z4; d[o + 7 * s] = z11 - z4;
}

class BitWriter {
    constructor(size) { this.buf = Buffer.alloc(size); this.n = 0; this.acc = 0; this.bits = 0; }
    byte(v) { if (this.n >= this.buf.length) { const b = Buffer.alloc(this.buf.length * 2); this.buf.copy(b); this.buf = b; } this.buf[this.n++] = v; }
    bytes(a) { for (let i = 0; i < a.length; i++) this.byte(a[i]); }
    put(code, len) {
        this.acc = (this.acc << len) | code; this.bits += len;
        while (this.bits >= 8) {
            const v = (this.acc >>> (this.bits - 8)) & 0xff; this.byte(v); if (v === 0xff) this.byte(0);
            this.bits -= 8; this.acc &= (1 << this.bits) - 1;
        }
    }
    flush() { if (this.bits > 0) this.put((1 << (8 - this.bits)) - 1, 8 - this.bits); }
}

function bitLen(v) { let a = v < 0 ? -v : v, n = 0; while (a) { n++; a >>= 1; } return n; }

function encodeBlock(w, blk, div, prevDc, dcT, acT) {
    fdct(blk);
    const q = new Int32Array(64);
    for (let i = 0; i < 64; i++) { const v = blk[ZIGZAG[i]] * div[ZIGZAG[i]]; q[i] = v < 0 ? -Math.round(-v) : Math.round(v); }
    const diff = q[0] - prevDc, dn = bitLen(diff);
    w.put(dcT[dn][0], dcT[dn][1]);
    if (dn) w.put(diff < 0 ? diff + (1 << dn) - 1 : diff, dn);
    let run = 0;
    for (let i = 1; i < 64; i++) {
        const v = q[i];
        if (!v) { run++; continue; }
        while (run > 15) { w.put(acT[0xf0][0], acT[0xf0][1]); run -= 16; }
        const n = bitLen(v), sym = (run << 4) | n;
        w.put(acT[sym][0], acT[sym][1]);
        w.put(v < 0 ? v + (1 << n) - 1 : v, n);
        run = 0;
    }
    if (run) w.put(acT[0][0], acT[0][1]);
    return q[0];
}

function encode(rgba, width, height, quality) {
    const qL = scaledTable(Q_LUMA, quality), qC = scaledTable(Q_CHROMA, quality);
    const dL = fdctDivisors(qL), dC = fdctDivisors(qC);
    const w = new BitWriter(Math.max(65536, width * height));
    const seg = (marker, body) => { w.bytes([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]); w.bytes(body); };
    w.bytes([0xff, 0xd8]);
    seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    seg(0xdb, [0].concat(ZIGZAG.map((z) => qL[z])).concat([1]).concat(ZIGZAG.map((z) => qC[z])));
    seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    seg(0xc4, [0x00].concat(DC_L_BITS, DC_L_VALS, [0x10], AC_L_BITS, AC_L_VALS, [0x01], DC_C_BITS, DC_C_VALS, [0x11], AC_C_BITS, AC_C_VALS));
    seg(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
    const Y = [new Float64Array(64), new Float64Array(64), new Float64Array(64), new Float64Array(64)];
    const Cb = new Float64Array(64), Cr = new Float64Array(64);
    let pY = 0, pCb = 0, pCr = 0;
    for (let my = 0; my < height; my += 16) {
        for (let mx = 0; mx < width; mx += 16) {
            Cb.fill(0); Cr.fill(0);
            for (let y = 0; y < 16; y++) {
                const sy = Math.min(height - 1, my + y);
                for (let x = 0; x < 16; x++) {
                    const sx = Math.min(width - 1, mx + x), p = (sy * width + sx) * 4;
                    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
                    Y[(y >> 3) * 2 + (x >> 3)][(y & 7) * 8 + (x & 7)] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
                    const c = (y >> 1) * 8 + (x >> 1);
                    Cb[c] += (-0.168736 * r - 0.331264 * g + 0.5 * b) * 0.25;
                    Cr[c] += (0.5 * r - 0.418688 * g - 0.081312 * b) * 0.25;
                }
            }
            for (let k = 0; k < 4; k++) pY = encodeBlock(w, Y[k], dL, pY, HT.dcL, HT.acL);
            pCb = encodeBlock(w, Cb, dC, pCb, HT.dcC, HT.acC);
            pCr = encodeBlock(w, Cr, dC, pCr, HT.dcC, HT.acC);
        }
    }
    w.flush();
    w.bytes([0xff, 0xd9]);
    return w.buf.slice(0, w.n);
}

module.exports = { encode };

if (require.main === module) {
    const fs = require('fs');
    const a = process.argv.slice(2);
    if (a.length < 4) { console.error('usage: node jpeg.js <in.rgba> <width> <height> <out.jpg> [quality]'); process.exit(2); }
    const data = fs.readFileSync(a[0]), wd = +a[1], ht = +a[2];
    if (data.length < wd * ht * 4) { console.error('input too small for ' + wd + 'x' + ht); process.exit(1); }
    const out = encode(data, wd, ht, +(a[4] || 75));
    fs.writeFileSync(a[3] + '.part', out);
    fs.renameSync(a[3] + '.part', a[3]);
    process.stdout.write(String(out.length) + '\n');
}
