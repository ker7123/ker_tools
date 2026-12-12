'use strict';
// camprobe.js (ker-log full export; from ker-someip-export): READ-ONLY check of the head unit's camera video services.
// Builds proxies with BMW's own IFConfigGenerator (loaded from the MainApp bundle, the way
// alexp50/bmw-apps remote-telemetry-bridge does it, MIT). Only reads getters and listens to the
// notifications the car already broadcasts (PDC distances, gear, speed). No method is called, nothing is set. Prints one JSON line and exits (hard stop after 25 s).
const fs = require('fs');
const TARGETS = [{"id": "de.bmw.infotainment.sdi.aap.androidautoprojectedmanager.AndroidAutoProjectedManager", "short": "AndroidAutoProjectedManager", "inst": "AndroidAutoProjectedManagerInst1", "fields": {"entryButtonVisibility": "r", "featureConfiguration": "r", "isVideoStreaming": "r", "projectedGuidanceActive": "r", "projectedGuidanceMetadataAvailable": "r", "projectedSpeechActive": "r", "showAttentionScreen": "r"}}, {"id": "de.bmw.infotainment.video.cameraproxy.ICAM2Proxy", "short": "ICAM2Proxy", "inst": "1", "fields": {"cameraProxyState": "r", "currentState": "r", "streamInfo": "r", "targetBitrate": "r"}}, {"id": "de.bmw.infotainment.video.cameraproxy.CameraProxy", "short": "CameraProxy", "inst": "1", "fields": {"cameraProxyState": "r", "streamInfo": "r", "targetBitrate": "r"}}, {"id": "de.bmw.dass.XView3D", "short": "XView3D", "inst": "1", "fields": {"ActivationMode": "r", "BowlMolding": "r", "Brightness": "r", "Contrast": "r", "CurrentState": "r", "DegradationDriveRecorder": "r", "DegradationSideView": "r", "DegradationTopView": "r", "FeedbackSA2": "r", "Handshake": "r", "LeftPanelBirdsEyeView": "r", "ObstacleIdentification": "r", "PBAactive": "r", "PosAngleFreecamera": "r", "SBAactive": "r", "Trajectories": "r"}}, {"id": "de.bmw.infotainment.intelligence.cameraprovider.CameraProvider", "short": "CameraProvider", "inst": "1", "fields": {"cameraStatus": "r", "currentClient": "r", "framerate": "r", "illuminationMode": "r", "imageQuality": "r", "userClientAttached": "r"}}, {"id": "de.bmw.infotainment.video.dasvideo.DasVideo", "short": "DasVideo", "inst": "1", "fields": {"dasVideoState": "r", "watchdogState": "r"}}, {"id": "de.bmw.infotainment.video.cameraplayer.CameraPlayer", "short": "CameraPlayer#1", "inst": "1", "fields": {"cameraPlayerState": "r"}}, {"id": "de.bmw.infotainment.video.cameraplayer.CameraPlayer", "short": "CameraPlayer#2", "inst": "2", "fields": {"cameraPlayerState": "r"}}, {"id": "de.bmw.infotainment.video.cameraplayer.ParkCameraPlayer", "short": "ParkCameraPlayer", "inst": "1", "fields": {"cameraPlayerState": "r", "watchdogState": "r"}}, {"id": "de.bmw.infotainment.video.videobuffer.VideoBuffer", "short": "VideoBuffer", "inst": "VideoBuffer", "fields": {"currentConfiguration": "r", "currentStatus": "r"}}, {"id": "de.bmw.infotainment.video.videodisplaystatus.VideoDisplayStatus", "short": "VideoDisplayStatus", "inst": "1", "fields": {"videoDisplayStatus": "r"}}, {"id": "de.bmw.infotainment.video.cameraplayer.NiViCameraPlayer", "short": "NiViCameraPlayer", "inst": "1", "fields": {"cameraPlayerState": "r"}}, {"id": "de.bmw.dass.ParkDistanceInformation", "short": "ParkDistanceInformation", "inst": "1", "fields": {"FrontDistanceNotificationPDC2": "s", "RearDistanceNotificationPDC2": "s"}}, {"id": "de.bmw.dass.parking.ParkDistanceInformationProvision", "short": "ParkDistanceInformationProvision", "inst": "1", "fields": {"distanceNotificationPDCFront": "s", "distanceNotificationPDCRear": "s", "statusFunctionPDC2": "s"}}, {"id": "de.bmw.dass.parking.ParkDistanceInformationProvision", "short": "ParkDistanceInformationProvision#2", "inst": "2", "fields": {"distanceNotificationPDCFront": "s", "distanceNotificationPDCRear": "s", "statusFunctionPDC2": "s"}}, {"id": "de.bmw.dass.parking.PDCFunctions", "short": "PDCFunctions", "inst": "1", "fields": {"audibleMessagePDC": "s", "configurationStatusPDCFunctions": "r", "distanceNotificationFlankProtectionLeft": "s", "distanceNotificationFlankProtectionRight": "s", "drivingTube": "s", "statusFunctionActivePDC": "s", "statusFunctionPAL": "s"}}, {"id": "de.bmw.dass.parking.PDCFunctions", "short": "PDCFunctions#2", "inst": "2", "fields": {"audibleMessagePDC": "s", "configurationStatusPDCFunctions": "r", "distanceNotificationFlankProtectionLeft": "s", "distanceNotificationFlankProtectionRight": "s", "drivingTube": "s", "statusFunctionActivePDC": "s", "statusFunctionPAL": "s"}}, {"id": "de.bmw.infrastructure.VehicleInformation", "short": "Gear", "inst": "1", "fields": {"StatusReverseGear": "s", "statusGearboxDrive": "s"}}, {"id": "de.bmw.chassis.SpeedAcceleration", "short": "Speed", "inst": "1", "fields": {"vehicleSpeed": "rs"}}];
const out = { started: new Date().toISOString(), services: {} };
function finish() { try { process.stdout.write(JSON.stringify(out) + '\n'); } catch (e) {} process.exit(0); }
setTimeout(finish, 32000);
function loadGenerator() {
    const APPMGMT = '/usr/lib/oap-mainapp/src/AppManagement/AppManagement.js';
    const text = fs.readFileSync(APPMGMT, 'utf8');
    const m = /"someip-interfaces-generator\/IFConfigGenerator(?:\.js)?":(\d+)/.exec(text);
    if (!m) throw new Error('IFConfigGenerator not found');
    const tail = /,\{\},\[\d+\]\)\s*;?\s*$/;
    if (!tail.test(text)) throw new Error('unexpected AppManagement bundle');
    return new Function('require', 'return ' + text.replace(tail, ',{},[])'))(require)(m[1]);
}
let someip, gen, db;
try { someip = require('/usr/lib/someip.node'); } catch (e) { out.error = 'someip.node: ' + e.message; finish(); }
try { gen = loadGenerator(); } catch (e) { out.error = 'generator: ' + e.message; finish(); }
try { db = JSON.parse(fs.readFileSync('/etc/oap/someip/someip-interfaces.json', 'utf8')); } catch (e) { out.error = 'catalog: ' + e.message; finish(); }
let chain = Promise.resolve();
function tick(fn) { const r = chain.then(() => new Promise((res, rej) => setImmediate(() => { try { Promise.resolve(fn()).then(res, rej); } catch (e) { rej(e); } }))); chain = r.catch(() => {}); return r; }
const short = (v) => { try { const s = typeof v === 'object' ? JSON.stringify(v) : String(v); return s.length > 120 ? s.slice(0, 120) + '...' : s; } catch (e) { return '?'; } };
TARGETS.forEach((t) => {
    const r = out.services[t.short] = { available: null, fields: {}, heard: {} };
    let cfg;
    try {
        const one = { proxies: {}, providers: {} }; one.proxies[t.id] = { attributes: t.fields, instances: t.inst };
        const configs = gen.generate(db, one); cfg = configs[t.id] || configs[Object.keys(configs)[0]];
    } catch (e) { r.error = 'config: ' + e.message; return; }
    tick(() => someip.buildProxy(cfg, t.inst).then((p) => p.init().then(() => p))).then((p) => {
        try { p.subscribeToAvailability((a) => { r.available = !!a; }); } catch (e) { r.availErr = e.message; }
        Object.keys(t.fields).forEach((f) => {
            if (t.fields[f].indexOf('s') < 0) return;
            tick(() => p.subscribe({ name: f, onReceive: (v) => {
                const h = r.heard[f] || (r.heard[f] = { n: 0, first: null, last: null, changes: 0 });
                const sv = short(v); h.n++; if (h.first === null) h.first = sv; else if (sv !== h.last) h.changes++; h.last = sv;
            } })).catch((e) => { r.heard[f] = { error: String(e && e.message || e) }; });
        });
        setTimeout(() => {
            Object.keys(t.fields).forEach((f) => {
                if (t.fields[f].indexOf('r') < 0) return;
                tick(() => p.getValue(f, 2500)).then((v) => { r.fields[f] = short(v); }, (e) => { r.fields[f] = 'ERR ' + (e && e.message || e); });
            });
        }, 4000);
    }, (e) => { r.error = 'proxy: ' + (e && e.message || e); });
});
setTimeout(finish, 28000);
