// SPDX-License-Identifier: GPL-3.0-or-later
// LineSocket: Copyright (C) 2026 Isaak (from carplay_map_toggle/src/control.js, unchanged)
/**
 * control - the KER Log app's client of ker-log's control socket (ker-log 1.0.0).
 *
 *   app     -> ker-log  {"cmd":"status"} | {"cmd":"copy"} | {"cmd":"full"} | {"cmd":"cleanOld"} | {"cmd":"center","on":bool}
 *   ker-log -> app      {"ev":"status", version, upSec, session, services:{up,total,down},
 *                        logs:{n,bytes}, center:{n,bytes}, centerAgoSec, centerNote, limitsMB:{logs,center},
 *                        signals:{acc,turn,lca,autohold,mode,pdc,...}, usb:[{mp,ro,freeMB,old:[...]}],
 *                        busy:null|'copy'|'full'|'clean', last:{agoSec,what,ok,text}|null}
 *                       (on connect, after each command and every 2 s)
 *
 * KerLogControl turns the status into the page's five lines and four buttons (Korean texts).
 */
'use strict';

const EventEmitter = require('events');
const net = require('net');

const CTL_PATH = '/dev/shm/ker-log/ctl.sock';
const RETRY_MS = 1000;

/* One newline-delimited-JSON stream socket, reconnecting while open.
 * link: 'down' | 'up' | 'absent' (ENOENT) | 'refused' (ECONNREFUSED) | 'failed'.
 * Emits 'connect' and 'close'; each parsed object goes to onMessage(msg). */
class LineSocket extends EventEmitter {
    constructor(options) {
        super();
        const o = options || {};
        this.path = o.path;
        this.retryMs = o.retryMs || RETRY_MS;
        this._log = o.log || { info() {}, warn() {} };
        this._onMessage = o.onMessage || function () {};
        this.link = 'down';
        this.linkCode = null;
        this._open = false;
        this._socket = null;
        this._buf = '';
        this._retryTimer = null;
    }

    open() {
        if (!this._open) {
            this._open = true;
            this._connect();
        }
    }

    close() {
        this._open = false;
        clearTimeout(this._retryTimer);
        this._retryTimer = null;
        if (this._socket) {
            /* forgotten here, so its late events cannot touch a new connection */
            this._socket.end();
            this._socket = null;
        }
        this.link = 'down';
    }

    connected() {
        return this.link === 'up';
    }

    send(obj) {
        if (this._socket && this.link === 'up') {
            this._socket.write(JSON.stringify(obj) + '\n');
        }
    }

    _connect() {
        if (!this._open || this._socket) {
            return;
        }
        const socket = net.connect(this.path);
        this._socket = socket;
        this._buf = '';
        socket.setEncoding('utf8');
        socket.on('connect', () => {
            if (this._socket === socket) {
                this._log.info(`connected to ${this.path}`);
                this.link = 'up';
                this.linkCode = null;
                this.emit('connect');
            }
        });
        socket.on('data', (chunk) => {
            if (this._socket === socket) {
                this._onData(chunk);
            }
        });
        socket.on('error', (err) => {
            if (this._socket !== socket) {
                return;
            }
            const code = (err && err.code) || 'ERROR';
            this.link = code === 'ENOENT' ? 'absent' : code === 'ECONNREFUSED' ? 'refused' : 'failed';
            this.linkCode = code;
            this._log.warn(`${this.path}: ${code}`);
        });
        socket.on('close', () => {
            if (this._socket !== socket) {
                return;
            }
            this._socket = null;
            if (this.link === 'up') {
                this._log.info(`${this.path}: connection closed`);
                this.link = 'refused';
            }
            this.emit('close');
            this._retryTimer = setTimeout(() => {
                this._retryTimer = null;
                this._connect();
            }, this.retryMs);
        });
    }

    _onData(chunk) {
        this._buf += chunk;
        let nl;
        while ((nl = this._buf.indexOf('\n')) >= 0) {
            const line = this._buf.slice(0, nl).trim();
            this._buf = this._buf.slice(nl + 1);
            if (!line) {
                continue;
            }
            let msg = null;
            try {
                msg = JSON.parse(line);
            } catch (e) {
                this._log.warn(`bad line from ${this.path}: ${line.slice(0, 80)}`);
            }
            if (msg) {
                this._onMessage(msg, line);
            }
        }
    }
}


function mb(bytes) {
    const m = (bytes || 0) / (1024 * 1024);
    return m >= 10 ? `${Math.round(m)}MB` : `${m.toFixed(1)}MB`;
}

function ago(sec) {
    if (sec < 60) {
        return '방금';
    }
    const min = Math.round(sec / 60);
    return min < 60 ? `${min}분 전` : `${Math.floor(min / 60)}시간 ${min % 60}분 전`;
}

const JOB_TEXT = { copy: 'USB로 복사 중…', full: '차량 정보 내보내는 중… (약 1분)', clean: '옛 폴더 지우는 중…' };
const WHAT_TEXT = { copy: '복사', full: '전체 내보내기', clean: '옛 폴더 지우기' };
const ARM_MS = 5000;

class KerLogControl extends EventEmitter {
    /* options: ctlPath, retryMs, log ({info, warn}). Emits 'change'. */
    constructor(options) {
        super();
        const o = options || {};
        this._log = o.log || { info() {}, warn() {} };
        this.status = null;
        this.pressed = null;     /* a command sent, ker-log has not said busy yet */
        this.armedAt = 0;        /* "remove old folders" needs a second press within 5 s */
        this.ctl = new LineSocket({
            path: o.ctlPath || CTL_PATH,
            retryMs: o.retryMs,
            log: this._log,
            onMessage: (msg) => this._onMessage(msg)
        });
        this.ctl.on('connect', () => { this.status = null; this.emit('change'); });
        this.ctl.on('close', () => { this.status = null; this.pressed = null; this.emit('change'); });
    }

    open() { this.ctl.open(); }

    close() {
        this.ctl.close();
        this.status = null;
        this.pressed = null;
        this.armedAt = 0;
        this.emit('change');
    }

    connected() { return this.ctl.connected() && !!this.status; }

    hasUsb() { return !!(this.status && this.status.usb && this.status.usb.length); }

    busy() { return this.pressed || (this.status && this.status.busy) || null; }

    canRun() { return this.connected() && this.hasUsb() && !this.busy(); }

    hasOld() { return this.hasUsb() && (this.status.usb[0].old || []).length > 0; }

    armed() { return Date.now() - this.armedAt < ARM_MS; }

    _send(cmd, job) {
        this.pressed = job;
        this.ctl.send({ cmd: cmd });
        this.emit('change');
        /* never stays stuck if ker-log does not answer */
        setTimeout(() => {
            if (this.pressed === job) {
                this.pressed = null;
                this.emit('change');
            }
        }, 10000);
    }

    copy() {
        if (this.canRun()) {
            this._send('copy', 'copy');
        }
    }

    full() {
        if (this.canRun()) {
            this._send('full', 'full');
        }
    }

    /* 1.2.0: centre screen capture on / off (ker-log 1.4.1 keeps it off unless turned on). */
    centerToggle() {
        if (!this.connected()) {
            return;
        }
        this.ctl.send({ cmd: 'center', on: !this.status.centerOn });
    }

    screenButtonText() {
        if (!this.connected()) {
            return '센터 화면 캡처';
        }
        return this.status.centerOn ? '센터 화면 캡처 끄기' : '센터 화면 캡처 켜기';
    }

    /* 1.5.0 (ker-log 1.7.0): diagnostic reads. The check runs only in P; pressed again it stops and goes on next time. */
    diagJob() { return (this.status && this.status.diag && this.status.diag.job) || null; }

    diagCheck() {
        if (this.connected() && this.diagJob() !== 'watch') {
            this.ctl.send({ cmd: 'diagCheck' });
        }
    }

    diagWatch() {
        if (this.connected() && this.diagJob() !== 'check') {
            this.ctl.send({ cmd: 'diagWatch', on: this.diagJob() !== 'watch' });
        }
    }

    diagText() {
        if (this.diagJob() === 'check') {
            return '모듈 점검 멈추기';
        }
        return '모듈 점검 (P단, 읽기만, 약 10~20분)';
    }

    watchText() { return this.diagJob() === 'watch' ? 'ACC 값 추적 끄기' : 'ACC 값 추적 켜기 (모듈 점검 뒤에)'; }

    /* the last line while a diagnostic job runs, and its result for 10 minutes */
    diagLine() {
        const d = this.status && this.status.diag;
        if (!d) {
            return null;
        }
        if (d.job) {
            return d.text || '진단 시작 중';
        }
        const r = d.result;
        return r ? `${r.what === 'watch' ? 'ACC 값 추적' : '모듈 점검'} ${r.ok ? '끝' : '안 됨'}: ${r.text}` : null;
    }

    cleanOld() {
        if (!this.canRun() || !this.hasOld()) {
            return;
        }
        if (!this.armed()) {
            this.armedAt = Date.now();
            this.emit('change');
            setTimeout(() => this.emit('change'), ARM_MS + 50);
            return;
        }
        this.armedAt = 0;
        this._send('cleanOld', 'clean');
    }

    /* ---- the page's lines ---- */
    recordText() {
        if (this.ctl.link === 'down' || (this.ctl.connected() && !this.status)) {
            return '기록 서비스에 연결 중…';
        }
        if (!this.ctl.connected()) {
            return '기록 서비스가 꺼져 있음 (Store에서 KER Log 설치)';
        }
        const s = this.status;
        const min = Math.floor((s.upSec || 0) / 60);
        const svc = s.services || {};
        return `기록 중 ${min}분 · 주행 로그 ${(s.logs || {}).n || 0}개 ${mb((s.logs || {}).bytes)} · 신호 연결 ${svc.up || 0}/${svc.total || 0}`;
    }

    screensText() {
        if (!this.connected()) {
            return ' ';
        }
        const s = this.status;
        const c = s.center || {};
        if (s.centerOn === false) {
            return `센터 화면 캡처 꺼짐 · 저장된 ${c.n || 0}장 ${mb(c.bytes)}`;
        }
        const when = s.centerAgoSec === null || s.centerAgoSec === undefined ? '아직 없음' : `마지막 ${ago(s.centerAgoSec)}`;
        return `센터 화면 ${c.n || 0}장 ${mb(c.bytes)} / 최대 ${(s.limitsMB || {}).center || 30}MB · ${when}`;
    }

    /* 1.4.0 (ker-log 1.6.0): the decoded FASuS longitudinal guidance, so a +/- or distance button press shows at once.
       "ACC 신호 없음 (그룹2 0)" = the value never came: the car does not send event group 2 to us. */
    accText() {
        const a = this.status.acc;
        if (!a) {
            return 'ACC ?';
        }
        /* 1.6.0 (ker-log 1.8.0): ACC as the HUD shows it comes first */
        const h = a.hud;
        if (h && h.n) {
            const st = { on: '켜짐', standby: '대기', off: '꺼짐' }[h.state] || '?';
            const v = (x) => (x === null || x === undefined ? '-' : x);
            return `ACC(HUD) ${st} 설정 ${v(h.set)} 막대 ${v(h.bars)}`;
        }
        if (!a.n && h) {
            return `ACC 신호 없음 (HUD ${h.up ? '값 0' : '꺼짐'}, 그룹2 ${a.fasusG2})`;
        }
        if (!a.n) {
            return a.fasusUp ? `ACC 신호 없음 (그룹2 ${a.fasusG2})` : 'ACC 신호 없음 (FASuS 꺼짐)';
        }
        const set = a.set === null || a.set === undefined ? '-' : a.set;
        const gap = a.gap === null || a.gap === undefined ? '-' : a.gap;
        const offer = a.offer === 'RAISE' ? ' · ▲제안' : a.offer === 'REDUCE' ? ' · ▼제안' : '';
        return `ACC ${a.on ? '켜짐' : '꺼짐'} 설정 ${set} 거리 ${gap}${offer}`;
    }

    signalsText() {   // 1.3.0: ACC first (ker-log 1.5.0 ACC search); 1.4.0: decoded
        if (!this.connected()) {
            return ' ';
        }
        const g = this.status.signals || {};
        return `${this.accText()} · HUD설정 ${g.hud || 0} · 깜빡이 ${g.turn || 0} · 측후방 ${g.lca || 0} · 오토홀드 ${g.autohold || 0} · 주행모드 ${g.mode || 0} · PDC ${g.pdc || 0} · 토크 ${g.torque || 0} · 보조 ${g.assist || 0}`;
    }

    usbText() {
        if (!this.connected()) {
            return ' ';
        }
        if (!this.hasUsb()) {
            return 'USB 없음 - FAT32 USB를 꽂아 주세요';
        }
        const u = this.status.usb[0];
        const free = u.freeMB >= 1024 ? `${(u.freeMB / 1024).toFixed(1)}GB` : `${u.freeMB}MB`;
        const old = (u.old || []).length ? ` · 옛 폴더 ${u.old.length}개 있음` : '';
        return (u.freeMB >= 0 ? `USB 있음 · 여유 ${free}` : 'USB 있음') + old;
    }

    lastText() {
        if (!this.connected()) {
            return ' ';
        }
        const job = this.busy();
        if (job) {
            return `${JOB_TEXT[job] || '작업 중…'} USB를 빼지 마세요`;
        }
        const l = this.status.last;
        const d = this.diagLine();
        if (d && (this.diagJob() || !l || (l.agoSec || 0) * 1000 > this.status.diag.resultAgoMs)) {
            return d;
        }
        if (!l) {
            return 'USB 복사 기록 없음 (USB가 있으면 시동 1분 뒤, 10분마다 자동 복사)';
        }
        return `${ago(l.agoSec || 0)} ${WHAT_TEXT[l.what] || l.what} ${l.ok ? '완료' : '실패'}: ${l.text}`;
    }

    copyText() { return this.busy() === 'copy' ? 'USB로 복사 중…' : 'USB로 복사'; }

    fullText() { return this.busy() === 'full' ? '내보내는 중…' : '차량 정보까지 전체 내보내기'; }

    cleanText() {
        if (this.busy() === 'clean') {
            return '지우는 중…';
        }
        if (this.armed()) {
            return '한 번 더 누르면 ker-drive-log, mgu-export 폴더를 지웁니다';
        }
        return this.hasOld() ? 'USB의 옛 폴더 지우기' : 'USB의 옛 폴더 지우기 (없음)';
    }

    _onMessage(msg) {
        if (msg && msg.ev === 'status') {
            this.status = msg;
            if (msg.busy) {
                this.pressed = null;   /* ker-log has taken over */
            }
            this.emit('change');
        }
    }
}

module.exports = { KerLogControl, LineSocket, CTL_PATH };
