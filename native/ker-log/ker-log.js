// SPDX-License-Identifier: GPL-3.0-or-later
// ker-log 1.11.0: one service for everything we collect from the car, and the only thing that writes to the USB stick.
// Replaces ker-drive-logger (0.6.2), "Drive log -> USB" (ker_drive_log_usb) and "SOME/IP catalog -> USB" (ker-someip-export).
//
//  - 1.11.0: the stock guidance views' content (GuidanceEventList.viewsChanged): it comes as a Map, which was written as {} until now.
//  - 1.10.0: the front camera's traffic lights (each light by itself, TLight.light), the combined speed limit, rain, weather,
//    tyre pressures; whether the car's position arrives (never the position itself)
//  - 1.9.0: navigation guidance (BMW's Guidance service, the Android Auto / CarPlay guidance flags); while a phone map guides,
//    the centre screen (if turned on) is taken every 4 s, to put the signals next to the picture. Listens only.
//  - 1.8.0: ACC as the HUD shows it (DisplayDataServer) and the HUD menu's settings (KombiIF statusHUDSelection); listens only.
//  - 1.7.0 diagnostic reads (diag.js): only after the app's button. Service 0x22 (read) and nothing else.
//  - Drive signals: listens only (subscribes to notifications the car already broadcasts; no method is called,
//    nothing on the car is set). One JSON line per real change to /var/opt/ker-log/logs (30 MB at most).
//    CRC / alive counter fields are dropped, so a signal whose only change is its counter is not written again.
//  - Centre screen: every 10 s while the car moves, kept when the picture changed, as JPEG (30 MB at most).
//    1.4.1: off by default; the app's button turns it on or off (kept in /var/opt/ker-log/settings.json).
//  - USB: <stick>/ker-log/ mirrors the car's logs and screens (60 s after start or wake-up, every 10 min, and on the
//    app's button), plus the ambient / cluster / AA map apps' logs. Files the car has dropped are dropped on the stick
//    too, so the folder never grows past the limits above. 1.4.0: logs stay on the stick when the car drops them
//    (100 MB at most there), so a drive is never lost between two copies.
//  - "Full export" (button): the car information for development (SOME/IP catalog, HMI file list, stock ACC
//    graphics, camera check, journals) to <stick>/ker-log/car-info/.
//  - "Remove old folders" (button): deletes <stick>/ker-drive-log and <stick>/mgu-export, the old tools' folders.
// Control socket for the app: /dev/shm/ker-log/ctl.sock (newline-delimited JSON).
'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const zlib = require('zlib');

const VERSION = '1.11.0';
const ROOT = process.env.KER_LOG_ROOT || '/var/opt/ker-log';
const DATA = path.join(ROOT, 'logs');
const CENTER = path.join(ROOT, 'center');
const CATALOG = process.env.KER_LOG_CATALOG || '/etc/oap/someip/someip-interfaces.json';
const SOMEIP_NODE = process.env.KER_LOG_SOMEIP || '/usr/lib/someip.node';
const MOUNTS = process.env.KER_LOG_MOUNTS || '/proc/mounts';
const CTL = process.env.KER_LOG_CTL || '/dev/shm/ker-log/ctl.sock';
const GRABBER = process.env.KER_LOG_GRABBER || 'winston-grabber';
const SYS = process.env.KER_LOG_SYS || '';            // tests: a fake root for /var/opt, /etc, /mnt/dataro
const DIAGDIR = path.join(ROOT, 'diag');
const FILE_MAX = 8 * 1024 * 1024;
const LOG_TOTAL = 30 * 1024 * 1024;
const CENTER_TOTAL = 60 * 1024 * 1024;   // 1.9.0: 30 -> 60, about 40 minutes of guidance
const CENTER_EVERY_MS = +process.env.KER_LOG_CENTER_EVERY || 10000;
const CENTER_GUIDE_MS = Math.min(CENTER_EVERY_MS, +process.env.KER_LOG_CENTER_GUIDE || 4000);   // 1.9.0: while a phone map guides
const CENTER_FIRST_MS = +process.env.KER_LOG_CENTER_FIRST || 30000;
const JPEG_QUALITY = 75;
const SETTINGS = path.join(ROOT, 'settings.json');
// 1.4.1: centre screen capture is off unless turned on in the app (KER_LOG_CENTER_ON=1 for tests)
let centerOn = process.env.KER_LOG_CENTER_ON === '1';
try { const st = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); if (typeof st.centerOn === 'boolean') centerOn = st.centerOn; } catch (e) {}
function saveSettings() {
    try { const tmp = SETTINGS + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ centerOn: centerOn }) + '\n'); fs.renameSync(tmp, SETTINGS); }
    catch (e) { note('settings: ' + e.message); }
}
const FREE_MIN_KB = 300 * 1024;
const USB_FIRST_MS = +process.env.KER_LOG_USB_FIRST || 60000;
const USB_EVERY_MS = 600000;
const USB_LOG_MAX = 100 * 1024 * 1024;   // 1.4.0: logs kept on the stick (oldest dropped first)
const WAKE_GAP_MS = 120000;     // the head unit slept: a new session (new file names) starts
const RETRY_MS = 60000;
const SUMMARY_MS = 60000;
const USB_DIR = 'ker-log';
const OLD_DIRS = ['ker-drive-log', 'mgu-export'];

const NAV_ID = 'de.bmw.infotainment.navigation.guiding.Guidance', AA_ID = 'de.bmw.infotainment.sdi.aap.androidautoprojectedmanager.AndroidAutoProjectedManager';
const NAV_PRIVATE = /Destination|Address|Favou?rite|Home|Contact|Phone|Waypoint|Position|Coordinate|Search|History|Speech/i;

// What to record. 'all' = every change; a number = at most one line per that many ms (chatty signals).
// A name the car's description lacks is skipped (and noted). Car-checked on 2026-12-11 unless marked.
const WANT = [
    // turn signals: Indicators.statusIndicateDirection (BLINKER_LINKS_EIN / BLINKER_RECHTS_EIN / BEIDE_BLINKER_EIN / BEIDE_BLINKER_AUS)
    { id: 'de.bmw.body.Light', tag: 'Light', names: { Indicators: 'all', IndicatorSteeringColumn: 'all', StatusFunctionsIndicators: 'all',
        StatusFunctionsIndicators2: 'all', LowBeam: 5000, statusOperationLightExterior: 'all' } },   // 1.4.0 LowBeam: its light sensor value changes all the time
    // lane change warning (mirror triangle): an EVENT, so it has to be asked for as a broadcast (1.0.0 fix; not seen yet)
    { id: 'de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance', tag: 'LCA',
        names: { requestWarningSteeringWheelExteriorMirror: 'all', lateralCollisionAvoidanceQualifiers: 'all' } },
    // 1.1.0: FASuS whole (all: every notified name, at most one line a second for those not listed) - lane keeping /
    // steering assist candidates (displayDrivingAssistentSystemsMode ...)
    { id: 'de.bmw.infotainment.fasus.FASuS', tag: 'FASuS', all: 1000, names: { statusDistanceSideProtectionLeft: 300, statusDistanceSideProtectionRight: 300,
        statusPDCDistanceFront2: 300, statusPDCDistanceRear2: 300, statusPDCStatusFunction: 'all', statusCrossTrafficAlert: 'all',
        displayDriverAssistenceSystemLongitudinalGuidance: 'all', statusFAS: 'all', statusNextSpeedLimitRecognition: 'all' } },
    { id: 'de.bmw.dass.ParkDistanceInformation', tag: 'PDC', names: { FrontDistanceNotificationPDC2: 300, RearDistanceNotificationPDC2: 300 } },
    { id: 'de.bmw.dass.parking.PDCFunctions', tag: 'PDCFn', names: { statusFunctionActivePDC: 'all', distanceNotificationFlankProtectionLeft: 300,
        distanceNotificationFlankProtectionRight: 300, audibleMessagePDC: 300 } },
    { id: 'de.bmw.dass.GapVehicleAhead', tag: 'Gap', names: { GapVehicleDrivingAhead: 1000 } },
    // Auto Hold: StandStillFunction.statusAutoH (AUTOH_NICHT_AKTIVIERT / ..._HAELT_FAHRZEUG_NICHT / ..._HAELT_FAHRZEUG)
    { id: 'de.bmw.chassis.VehicleStabilizationManagement', tag: 'VSM', names: { displayEPBOperation: 'all', StandStillFunction: 'all' } },
    // drive mode: statusFESVehicleDynamicSwitchHMI.actualValueModeDrivingExperience
    { id: 'de.bmw.infotainment.drivingexcitement.FES', tag: 'FES', names: { statusFESVehicleDynamicSwitchHMI: 'all', statusFESDriveDynamics: 'all',
        statusFESDisplay: 'all', statusFESDriveStrategy: 'all', statusSwitchDriveDynamicSport2: 'all',
        // 1.1.0 cluster torque / power: actualValueTorqueCrankshaft (raw 2047 = 0 Nm, 0.5 Nm a step: Cluster Redline's notes)
        statusActualValueTorque2: 500 } },
    { id: 'de.bmw.infotainment.vehicle.CDS', tag: 'CDS', names: { statusGearIndicator: 'all', statusHandBrake: 'all', statusEngineStatus: 'all',
        statusEngineTemperature: 5000, statusEngineSpeed2: 1000 } },
    { id: 'de.bmw.infotainment.vehicle.CDS2', tag: 'CDS2', names: { statusIndicate: 'all', statusBeltContacts2: 'all',
        statusInjectionVolume: 500, statusLateralAccelerationMassCenter: 500, statusLongitudinalAccelerationMassCenter: 500 } },
    { id: 'de.bmw.infotainment.vehicle.Vehicle2', tag: 'Veh2', names: { statusStandstillFunctions: 'all', statusExteriorLightDynamic: 'all',
        statusLightStatus: 'all', statusDisplayedCCMessage: 'all' } },
    { id: 'de.bmw.chassis.SpeedAcceleration', tag: 'Speed', names: { vehicleSpeed: 1000 } },
    { id: 'de.bmw.infotainment.misc.ComfortFunctionIuK', tag: 'IuK', names: { statusAmbientLightInteriorColour: 'all', statusAmbientLightInteriorUserSetting: 'all' } },
    { id: 'de.bmw.body.interiorillumination.AmbientLight', tag: 'Ambient', names: { ambientLightActive: 'all', brightnessAmbientLight: 'all',
        currentProgram: 'all', currentInteriorLightProfile: 'all', alertsAmbientLightActive: 'all', mModeAmbientLightActive: 'all' } },
    { id: 'de.bmw.dass.driverassistanceapplications.TrafficSignDisplayControl', tag: 'TSD', names: { displaySpeedLimitAndNoPassingRestriction: 'all',
        displayForesight: 1000, displayColorLabel: 'all', displayDriverAssistanceLongitudinal: 1000 } },
    { id: 'de.bmw.infotainment.checkcontrol.CheckControlMaster', tag: 'CC', names: { basicList: 'all' } },
    { id: 'de.bmw.infotainment.KombiIF', tag: 'KombiIF', names: { statusActiveCCMessage: 'all', statusMenuCCMessage: 'all', statusRangeTankStatus: 10000,
        statusDrivingStyleDisplay: 5000, statusECORange: 5000, statusBordcomputerAverage: 5000,
        // 1.6.0 ECO PRO bonus distance candidate ("ECO range won") and the coasting distance
        statusECORangeWon: 5000, statusDisplayMileageSailing: 5000,
        // 1.8.0 the HUD menu (iDrive > Head-up display > displayed information): raw here, what changed in HUD.change
        statusHUDSelection: 500 } },
    // 1.8.0 what the cluster and the HUD show: set speed, ACC symbol and bars, steering wheel (nhocleopro/bmw-idrive7-apps
    // reads the set speed and its state here on an X3 G01; facts only, no code taken; not seen on this car yet). It holds the
    // shown speed too, so the raw value is written every 5 s at most and every ACC change goes to ACC.hud.
    { id: 'de.bmw.infotainment.displaydataserver.DisplayDataServer', tag: 'DDS', big: true, avail: true, names: { functionalLibraryData: 5000 } },
    { id: 'de.bmw.infotainment.displaydata.DisplayDataServer2', tag: 'DDS2', big: true, avail: true, names: { functionalLibraryData: 5000 } },
    // 1.9.0 navigation guidance for the HUD: BMW's own guidance (next turn and its distance, lanes, road). Whether it is filled
    // while Android Auto (Naver) guides is what this is for. Names that look like places or addresses are left out.
    { id: NAV_ID, tag: 'Nav', all: 500, skip: NAV_PRIVATE, avail: true, names: {} },
    { id: AA_ID, tag: 'AA', avail: true, names: { isVideoStreaming: 'all', projectedGuidanceActive: 'all', projectedGuidanceMetadataAvailable: 'all' } },
    // 1.1.0 economy candidates (instant km/L, trip average, coasting, recuperation)
    { id: 'de.bmw.infotainment.resetlogic.ResetLogic', tag: 'Reset', names: { currentConsumption: 1000, averageConsumption: 5000, statusCoastingIgr: 'all' } },
    { id: 'de.bmw.infotainment.drivingexcitement.Efficiencytainment', tag: 'Eff', names: { statusPowerRelativRecuperation: 500 } },
    // 1.1.0 steering wheel angle (to see a steering assist's work) and the drive assist view (ACC state, car followed)
    { id: 'de.bmw.chassis.SteeringAngle', tag: 'Steer', names: { ActualSteeringAngleDriver: 300 } },
    { id: 'de.bmw.dass.AssistedDrivingViewFunctionInput', tag: 'ADV', names: { assistedDrivingViewFunctionInputIbVip: 500 } },
    { id: 'de.bmw.infrastructure.EnvironmentalInformation', tag: 'Env', names: { ExteriorTemperature: 10000 } },
    { id: 'de.bmw.body.DoorsWindowsRoofMirrors', tag: 'Doors', names: { CentralLockingSystemAndPanelStatus: 'all', CentralLockingSystemAndPanelStatus2: 'all' } },
    { id: 'de.bmw.body.drivinglight.LightswitchOperation', tag: 'LightSw', names: { foglightFront: 'all', foglightRear: 'all', mainLightswitchState: 'all',
        highBeam: 'all', highBeamAssistant: 'all', headlightFlasher: 'all', statusHighBeamAssistant: 'all' } },
    { id: 'de.bmw.dass.BeltContactSeatOccupancy', tag: 'Belt', names: { StatusBeltContactSeatOccupying: 'all', StatusActivationSeatbeltReminder: 'all' } },
    { id: 'de.bmw.infotainment.vehicle.TPMS', tag: 'TPMS', names: { statusTyresStatus: 'all', statusTyreState: 'all',
        statusTyrePressure: 30000, statusTargetTyrePressure: 'all', statusTyreTemperature: 30000 } },   // 1.10.0
    { id: 'de.bmw.powertrain.Powertrain', tag: 'PT', names: { dataDisplayGearboxSecure: 300 } },
    { id: 'de.bmw.infotainment.misc.MDrive', tag: 'MDrive', names: { dataDisplayGearbox: 'all' } },
    { id: 'de.bmw.infrastructure.VehicleInformation', tag: 'VehInfo', names: { StatusReverseGear: 'all', statusGearboxDrive: 'all', DataPowerTrain2: 1000 } },
    { id: 'de.bmw.environmentalmodel.SignRecognitionFrontCamera', tag: 'SignCam', names: { TrafficSignRecognitionFrontCamera: 1000 } },
    // 1.10.0 for the HUD, from other apps' code (facts only); none of them seen on this car yet.
    // Traffic light: a message is ONE light of those in view, about 14 a second, so the raw value is only a sample and the
    // hook below writes every light by its ID. Place, status and quality are what may tell a real light from a car's lamp.
    { id: 'de.bmw.environmentalmodel.TrafficLightRecognitionFrontCameraLegacy', tag: 'TLight', avail: true, names: { RecognitionTrafficLightCamera: 10000 } },
    // the combined speed limit (presentClassLimitSpeed x 5 km/h elsewhere), not the single signs of SignCam
    { id: 'de.bmw.dass.TrafficSignRecognition', tag: 'TSR', avail: true, names: { TrafficSignRecognition: 1000 } },
    { id: 'de.bmw.body.Wiper', tag: 'Wiper', avail: true, names: { rainSensorWiperSpeed: 2000, wiper: 2000 } },
    { id: 'de.bmw.environmentalmodel.environmentalconditions.Weather', tag: 'Weather', avail: true, names: { RecognitionWeather: 5000 } },
    // only whether a position arrives and its kind of fix (PICK below): the position itself is never written
    { id: 'de.bmw.infotainment.navigation.positioning.Positioning', tag: 'Pos', avail: true, names: { rawPositionData: 5000 } },
    { id: 'de.bmw.environmentalmodel.LaneBoundaries', tag: 'Lane', all: 5000, names: { LaneChange: 'all' } },   // 1.4.0: boundaries 12 KB a line, one every 5 s
    // 1.2.0 camera path for an ID6.5 turn view: Turn View's request (ICAM2Proxy) got no answer on this car, so watch which
    // camera / video service wakes up while the stock camera is shown (reverse, camera button, PDC at low speed).
    // Every notified name and the service availability; listens only, asks nothing of the camera.
    { id: 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy', tag: 'Cam.ICAM2', inst: '1', all: 'all', avail: true, names: {} },
    { id: 'de.bmw.infotainment.video.cameraproxy.CameraProxy', tag: 'Cam.Proxy', inst: '1', all: 'all', avail: true, names: {} },
    { id: 'de.bmw.dass.XView3D', tag: 'Cam.XView3D', inst: '1', all: 1000, avail: true, names: {} },
    { id: 'de.bmw.infotainment.intelligence.cameraprovider.CameraProvider', tag: 'Cam.Provider', inst: '1', all: 'all', avail: true, names: {} },
    { id: 'de.bmw.infotainment.video.dasvideo.DasVideo', tag: 'Cam.DasVideo', inst: '1', all: 'all', avail: true, names: {} },
    { id: 'de.bmw.infotainment.video.cameraplayer.CameraPlayer', tag: 'Cam.Player1', inst: '1', all: 'all', avail: true, names: {} },
    { id: 'de.bmw.infotainment.video.cameraplayer.CameraPlayer', tag: 'Cam.Player2', inst: '2', all: 'all', avail: true, names: {} },
    { id: 'de.bmw.infotainment.video.cameraplayer.ParkCameraPlayer', tag: 'Cam.Park', inst: '1', all: 'all', avail: true, names: {} },
    { id: 'de.bmw.infotainment.video.cameraplayer.NiViCameraPlayer', tag: 'Cam.NiVi', inst: '1', all: 'all', avail: true, names: {} },
    { id: 'de.bmw.infotainment.video.videodisplaystatus.VideoDisplayStatus', tag: 'Cam.Display', inst: '1', all: 'all', avail: true, names: {} },
    { id: 'de.bmw.infotainment.video.videobuffer.VideoBuffer', tag: 'Cam.Buffer', inst: 'VideoBuffer', all: 'all', avail: true, names: {} }
];
// 1.1.0: lane keeping / steering assist is not known on this car: every other catalog interface whose name looks like
// it is recorded whole (at most one line a second a name). Listens only, as the rest.
const ASSIST_RE = /Lateral|LaneKeep|LaneDeparture|LaneBoundar|SteeringAssist|HandsO(n|ff)|DrivingAssist|DriverAssist|Spurhalte/i;
// 1.3.0 surround view ("Tesla view") candidates: object lists from the cameras / radars (position, type, lane of the cars
// around), e.g. KeepDistanceObjectsLegacy. Recorded whole, one line a second a name (object lists are big and change fast).
// 1.4.0: the front camera list works (2026-12-13 drive: position, class, lane share of each car). Its error and
// probability side lists (StandardDeviation, Probability, Movement) took 3/4 of the log and filled the 30 MB in 6 minutes,
// so they are left out; the rest is written once every 2 s, with only the filled object slots and rounded numbers.
const OBJECT_SKIP = /StandardDeviation|Probability|^ObjectMovement$/;
const OBJECT_EVERY_MS = 2000;
const OBJECT_RE = /Object|TrafficParticipant|RoadUser|Surrounding|EnvironmentModel|Fusion/i;
const OBJECT_NS = /^de\.bmw\.(dass|environmentalmodel|infotainment\.fasus)\./;
// 1.5.0 ACC search: the ACC signals recorded so far (ADV, FASuS longitudinal guidance, TSD longitudinal) have not shown
// the set speed or the distance step, yet the HUD shows both, so they come from some other service. The whole catalog
// is searched (every namespace):
//  - an interface whose name looks like ACC / cruise / longitudinal guidance / HUD: recorded whole (one line a second a
//    name; a name whose value is big, one line every 10 s), its availability too (it may only come up with ACC on)
//  - in any other interface, the notified names that look like ACC (set speed, distance step, cruise, steering wheel
//    buttons): those names (one line every 0.5 s at most)
// Listens only, as the rest. The hits go to the log ('acc candidates:') and, with the names the car does not notify and
// the methods (never called), to car-info/acc-catalog.txt in the full export.
const ACC_IF_RE = [/Longitudinal(?!Acceleration)|Cruise|SpeedControl|DistanceControl|Tempomat|SpeedLimitAssist|SpeedLimitInfo|HeadUp|SetSpeed|DesiredSpeed/i,
    /ACC(?![a-z])|Acc(?=[A-Z_0-9]|$)|HUD|DCC/, /^DisplayDataServer/];
const ACC_NAME_RE = [/Longitudinal(?!Acceleration)|Cruise|SetSpeed|SpeedSet|DesiredSpeed|TargetSpeed|WishSpeed|Wunschgeschw|Sollgeschw|Tempomat|DistanceLevel|DistanceStep|DistanceStage|TimeGap|Zeitluecke|Abstandsstufe|FollowDistance|SpeedLimitAssist|SpeedLimitInfo|SpeedAdopt|SpeedTakeover|Uebernahme|SteeringWheelButton|Lenkradtaste/i,
    /ACC(?![a-z])|Acc(?=[A-Z_0-9]|$)|^acc(?=[A-Z_0-9]|$)|DCC|MFL/];
const accIf = (short) => ACC_IF_RE.some((r) => r.test(short));
const accName = (n) => ACC_NAME_RE.some((r) => r.test(n));
const ACC_EVERY_MS = 1000, ACC_NAME_MS = 500, ACC_BIG = 4096, ACC_BIG_MS = 10000;
const accFound = [];   // [{ id, tag, how: 'whole' | 'names', names: [...] }]
// 1.9.0 guidance search: other navigation / phone projection interfaces whose notified names look like turn guidance
const NAV_NS = /^de\.bmw\.infotainment\.(navigation|sdi)\./i;
const NAV_RE = /Guid|Man(o?eu)ver|TurnByTurn|LaneInfo|Intersection|ProjectedNav|Dart(?![a-z])/i;
const NAV_EVERY_MS = 1000;
function notified(entry) {
    return Object.keys(entry.fields || {}).filter((n) => entry.fields[n] && entry.fields[n].notifier).concat(Object.keys(entry.events || {}));
}
function discover() {
    if (!db) return;
    const I = db.interfaces || db, have = new Set(WANT.map((w) => w.id)), found = [], objs = [], accs = [], navs = [];
    // ACC names inside the interfaces already listed above (TSD, KombiIF, CDS ...): added to them
    WANT.forEach((w) => {
        const e = I[w.id]; if (!e || w.all) return;
        const add = notified(e).filter((n) => accName(n) && !(n in w.names));
        if (!add.length) return;
        add.forEach((n) => { w.names[n] = ACC_NAME_MS; });
        accFound.push({ id: w.id, tag: w.tag, how: 'names', names: add }); accs.push(w.tag + '(' + add.join(',') + ')');
    });
    Object.keys(I).forEach((id) => {
        if (have.has(id)) return;
        const short = id.split('.').pop();
        if (NAV_NS.test(id)) {
            const whole = NAV_RE.test(short), hits = notified(I[id]).filter((n) => (whole || NAV_RE.test(n)) && !NAV_PRIVATE.test(n));
            if (hits.length) {
                const tag = 'Nav.' + short, names = {};
                hits.forEach((n) => { names[n] = NAV_EVERY_MS; });
                WANT.push({ id: id, tag: tag, big: short !== 'GuidanceEventList', avail: true, names: names }); have.add(id); navs.push(tag + '(' + hits.join(',') + ')');
                return;
            }
        }
        if (accIf(short)) {
            const tag = 'Acc.' + short;
            WANT.push({ id: id, tag: tag, all: ACC_EVERY_MS, big: true, avail: true, names: {} }); have.add(id);
            accFound.push({ id: id, tag: tag, how: 'whole', names: notified(I[id]) }); accs.push(tag);
            return;
        }
        const hits = notified(I[id]).filter(accName);
        if (hits.length && !(ASSIST_RE.test(short) || (OBJECT_NS.test(id) && OBJECT_RE.test(short)))) {
            const tag = 'Acc.' + short, names = {};
            hits.forEach((n) => { names[n] = ACC_NAME_MS; });
            WANT.push({ id: id, tag: tag, big: true, names: names }); have.add(id);
            accFound.push({ id: id, tag: tag, how: 'names', names: hits }); accs.push(tag + '(' + hits.join(',') + ')');
            return;
        }
        if (ASSIST_RE.test(short)) {
            const tag = 'X.' + short;
            WANT.push({ id: id, tag: tag, all: 1000, names: {} }); found.push(tag); have.add(id);
        } else if (OBJECT_NS.test(id) && OBJECT_RE.test(short)) {
            const tag = 'Obj.' + short;
            WANT.push({ id: id, tag: tag, all: OBJECT_EVERY_MS, skip: OBJECT_SKIP, avail: true, names: {} }); objs.push(tag); have.add(id);
        }
    });
    note('assist candidates: ' + (found.length ? found.join(', ') : 'none'));
    note('object candidates: ' + (objs.length ? objs.join(', ') : 'none'));
    note('acc candidates: ' + (accs.length ? accs.join(', ') : 'none'));
    note('guidance candidates: ' + (navs.length ? navs.join(', ') : 'none'));
}
// 1.5.0: the catalog's ACC-looking interfaces and names, for car-info/acc-catalog.txt (with what was received so far)
function accCatalog() {
    if (!db) return 'no catalog\n';
    const I = db.interfaces || db, out = ['ker-log ' + VERSION + ' ACC search, ' + new Date().toISOString(),
        'whole = interface name looks like ACC (recorded whole); names = only these names recorded; - = not recorded',
        'per name: kind (field+notify / field / event / method), then received/written count and the last value written', ''];
    Object.keys(I).sort().forEach((id) => {
        const e = I[id], short = id.split('.').pop();
        const kinds = [];
        Object.keys(e.fields || {}).forEach((n) => kinds.push([n, e.fields[n] && e.fields[n].notifier ? 'field+notify' : 'field']));
        Object.keys(e.events || {}).forEach((n) => kinds.push([n, 'event']));
        Object.keys(e.methods || {}).forEach((n) => kinds.push([n, 'method']));
        const whole = accIf(short), hits = kinds.filter((k) => whole || accName(k[0]));
        if (!hits.length) return;
        const f = accFound.find((x) => x.id === id), w = WANT.find((x) => x.id === id);
        out.push(id + '  (service ' + e.serviceId + ', ' + (f ? f.how + ', tag ' + f.tag : w ? 'tag ' + w.tag : '-') + (w && svc[w.tag] ? ', ' + svc[w.tag] : '') + ')');
        hits.forEach((k) => {
            const st = w && stats[w.tag + '.' + k[0]];
            out.push('    ' + k[0] + '  ' + k[1] + (st ? '  ' + st.n + '/' + st.logged + (st.last ? '  ' + String(st.last).slice(0, 300) : '') : ''));
        });
    });
    if (out.length === 4) out.push('(nothing found)');
    return out.join('\n') + '\n';
}
// the counts the app shows (status line "signals")
const KEY_SIGNALS = { hud: /^HUD\.change$/, acc: /^(ACC\.(state|hud2?)$|Acc\.|ADV\.|FASuS\.displayDriverAssistenceSystemLongitudinalGuidance$|TSD\.displayDriverAssistanceLongitudinal$)/, turn: /^Light\.Indicators$/, lca: /^LCA\./, autohold: /^VSM\.StandStillFunction$/, mode: /^FES\.statusFESVehicleDynamicSwitchHMI$/,
    pdc: /^(PDC|FASuS\.statusPDC)/, cam: /^Cam\./, objects: /^Obj\./, torque: /^FES\.statusActualValueTorque2$/, assist: /^(FASuS\.display|Lane\.|X\.)/ };

// 1.6.0 ACC decode. The car's own description of FASuS displayDriverAssistenceSystemLongitudinalGuidance (0xb50e event
// 0x8002, event group 2) holds the set speed (valueRequestSpeed) and the distance step (displayGapChoice) by name; it was
// recorded raw (every 0.5 s at most) but nothing read it. Now each received value is also turned into one small line
// "ACC.state" (only when it changes), and the speed-adoption offer of the HUD ("raise / lower the set speed",
// FASuS displayForesight) into "ACC.suggest". The units are not checked on the car yet: the raw numbers are kept as they
// come (4095 / 15 = "not filled" -> null). Listens only, as the rest.
const ACC_SRC = 'FASuS.displayDriverAssistenceSystemLongitudinalGuidance', SUGGEST_SRC = 'FASuS.displayForesight';
const E_LDM = { 0: 'NONE', 1: 'XCC_AKTIV', 2: 'HDC_AKTIV', 3: 'SLD_AKTIV', 13: 'NOT_AVAILABLE', 14: 'ERROR', 15: 'UNFILLED' };
const E_ISA = { 0: 'ISA_NICHT_AKTIV', 1: 'ISA_AKTIV_MANUELL', 2: 'ISA_AKTIV_AUTOMATISCH', 3: 'UNFILLED' };
const E_GAPMODE = { 0: 'KEINE_ANFORDERUNG', 1: 'ADAPTIVE_ABSTANDSSTUFEN', 3: 'UNFILLED' };
const E_GAPINFO = { 0: 'KEINE_ANZEIGE_DER_AI', 2: 'ANZEIGE_DER_AI', 3: 'UNFILLED' };
const E_OFFER = { 0: 'KEIN_UEBERNAHMEANGEBOT', 1: 'REDUCE', 2: 'RAISE', 3: 'INVALID' };
function en(v, map) { return typeof v === 'number' ? (map[v] || v) : (v === undefined ? null : v); }
function num(v, bad) { return typeof v === 'number' && v !== bad ? v : null; }
function accDecode(v) {
    if (!v || typeof v !== 'object') return null;
    const fn = en(v.activeFunctionDriverAssistenceSystemLDM, E_LDM);
    return { fn: fn, on: fn === 'XCC_AKTIV', set: num(v.valueRequestSpeed, 4095), setShown: num(v.displayRequestSpeed, 15),
        gap: num(v.displayGapChoice, 15), gapMode: en(v.displayGapChoiceMode, E_GAPMODE), gapShown: en(v.displayGapInformation, E_GAPINFO),
        isa: en(v.statusISA2, E_ISA), xcc: num(v.displayXCC, 4095), sld: num(v.displaySLD, 15) };
}
function offerOf(v) {   // the car may send the enum's name or its number
    const x = en(v, E_OFFER);
    return x === 'ANGEBOT_ZUR_ERHOEHUNG_DER_SETZGESCHWINDIGKEIT' ? 'RAISE' : x === 'ANGEBOT_ZUR_REDUKTION_DER_SETZGESCHWINDIGKEIT' ? 'REDUCE' : x;
}
function suggestDecode(v) {
    if (!v || typeof v !== 'object') return null;
    return { offer: offerOf(v.displayOperationTakeOverSuggestionSpeed), offer2: en(v.displayOperationTakeOverSuggestionSpeed2, {}),
        offerForesight: en(v.displayOperationTakeOverSuggestionSpeedForesight, {}), speed: num(v.displayTakeOverSuggestionSpeed, 15),
        offset: num(v.displayValueOffsetSuggestionSpeed, 255), isa: en(v.statusISA, E_ISA), limit: en(v.displaySpeedForesight, {}) };
}
const accLive = { n: 0, state: null, at: 0, suggest: null, sugAt: 0 };
function derived(name, fn, store) {   // a decoder fed every received value; writes "<name>" only when its result changes
    let lastKey = null;
    return (val) => {
        let d; try { d = fn(val); } catch (e) { d = null; }
        if (!d) return;
        store(d);
        const key = JSON.stringify(d);
        if (key === lastKey) return;
        lastKey = key; line('v', name, d);
        const st = stats[name] || (stats[name] = { n: 0, logged: 0, last: null });
        st.n++; st.logged++; st.last = key;
    };
}
const HOOKS = {};
HOOKS[ACC_SRC] = derived('ACC.state', accDecode, (d) => { accLive.n++; accLive.state = d; accLive.at = Date.now(); });
HOOKS[SUGGEST_SRC] = derived('ACC.suggest', suggestDecode, (d) => { accLive.suggest = d; accLive.sugAt = Date.now(); });
// 1.8.0 ACC as the HUD shows it. ldmSymColor is the set speed's symbol (off / active / standby ...); cruiseCtrlSpeedHUD the
// set speed, 65535 = none. On the X3 the number came for some seconds only and the symbol stayed, so the live state
// keeps the last number while the symbol is on; the log has what came. The names of the bars and the steering wheel are
// not checked on a car with ACC: kept as they come.
const E_SYM = { 0: 'LDM_OFF', 1: 'LDM_ACTIVE', 2: 'LDM_UEBERTRETEN', 3: 'LDM_STANDBY', 4: 'LDM_CRITICAL', 5: 'LDM_BRAKE_ONLY' };
const SYM_STATE = { LDM_OFF: 'off', LDM_STANDBY: 'standby', LDM_ACTIVE: 'on', LDM_UEBERTRETEN: 'on', LDM_CRITICAL: 'on', LDM_BRAKE_ONLY: 'on' };
function some(v) { return v === undefined ? null : v; }
function hudAccDecode(v) {
    if (!v || typeof v !== 'object') return null;
    const acc = v.activeCruiseControl || {}, tja = v.trafficJamAssist || {}, sym = en(v.ldmSymColor, E_SYM), sp = v.cruiseCtrlSpeedHUD;
    if (sym === null && sp === undefined && !v.activeCruiseControl) return null;
    return { state: SYM_STATE[sym] || null, set: typeof sp === 'number' && sp > 0 && sp < 400 ? sp : null, sym: sym, bars: some(acc.accBarsHUD),
        barsColor: some(acc.barsColorACC), car: some(acc.symbolACC), limiter: some(v.statusLimiter), wheel: some(tja.steeringWheel), hands: some(tja.ldmHandsSymbol) };
}
const hudAcc = {};   // tag -> { n, at, state, set (kept) }
['DDS', 'DDS2'].forEach((tag, i) => {
    const h = hudAcc[tag] = { n: 0, at: 0, state: null, set: null };
    HOOKS[tag + '.functionalLibraryData'] = derived('ACC.hud' + (i ? '2' : ''), hudAccDecode, (d) => {
        h.n++; h.at = Date.now(); h.state = d;
        if (d.set !== null) h.set = d.set; else if (d.state !== 'on' && d.state !== 'standby') h.set = null;
    });
});
function hudAccStatus() {   // the source with ACC on or waiting, else the first that sends
    const l = ['DDS', 'DDS2'], up = l.some((t) => svc[t] === 'up'), got = l.filter((t) => hudAcc[t].n);
    const t = got.find((x) => /^(on|standby)$/.test(hudAcc[x].state.state)) || got[0], h = t && hudAcc[t];
    return h ? { up: up, n: h.n, src: t, state: h.state.state, set: h.set, bars: h.state.bars } : { up: up, n: 0 };
}
// 1.8.0 HUD settings: one line per change with only the fields that changed; numbers also as the bits that went on / off
// (the menu's check boxes are bits), so ticking one item in the menu names its bit. Never written to the car.
function flat(v, pre, out) {
    Object.keys(v).forEach((k) => { const x = v[k]; if (x && typeof x === 'object') flat(x, pre + k + '.', out); else out[pre + k] = x; });
    return out;
}
function bitsOf(n) { const out = []; for (let i = 0; n >= 1 && i < 53; i++) { if (n % 2) out.push(i); n = Math.floor(n / 2); } return out; }
let hudSel = null;
HOOKS['KombiIF.statusHUDSelection'] = (v) => {
    if (!v || typeof v !== 'object') return;
    const now = flat(v, '', {}), was = hudSel, ch = {}; hudSel = now;
    if (!was) return;   // the first value: the raw line has it
    Object.keys(Object.assign({}, was, now)).forEach((k) => {
        const a = some(was[k]), b = some(now[k]); if (a === b) return;
        ch[k] = { was: a, now: b };
        if (Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b >= 0) {
            const x = bitsOf(a), y = bitsOf(b);
            ch[k].on = y.filter((i) => x.indexOf(i) < 0); ch[k].off = x.filter((i) => y.indexOf(i) < 0);
        }
    });
    if (!Object.keys(ch).length) return;
    line('v', 'HUD.change', ch);
    const st = stats['HUD.change'] || (stats['HUD.change'] = { n: 0, logged: 0, last: null });
    st.n++; st.logged++; st.last = JSON.stringify(ch);
};
// 1.9.0: does a phone map guide right now? (the centre screen is taken more often then)
HOOKS['AA.projectedGuidanceActive'] = (v) => { const x = v && typeof v === 'object' ? v.projectedGuidanceActive : v; ctx.guiding = x === true || x === 1 || x === 'true'; };
// 1.10.0: traffic lights, each ID by itself: a line at once when its colour, arrow, direction, status or quality changes, and
// every 0.5 s while only its place changes. 63 = no light: one line (null) when none has come for a second.
const LIGHT_MOVE_MS = 500, LIGHT_GONE_MS = 1000, LIGHT_NONE = 63, LIGHT = 'TLight.light';
let lights = {}, lightAt = 0;
function lightLine(d) {
    const st = stats[LIGHT] || (stats[LIGHT] = { n: 0, logged: 0, last: null });
    st.n++; st.logged++; st.last = JSON.stringify(d); line('v', LIGHT, d);
}
HOOKS['TLight.RecognitionTrafficLightCamera'] = (v) => {
    if (!v || typeof v !== 'object' || typeof v.trafficLightID !== 'number') return;
    const now = Date.now(), id = v.trafficLightID;
    if (id === LIGHT_NONE) { if (lightAt && now - lightAt >= LIGHT_GONE_MS) { lights = {}; lightAt = 0; lightLine(null); } return; }
    lightAt = now;
    const d = { id: id, color: some(v.trafficLightColor), arrow: some(v.trafficLightArrow), dir: some(v.trafficLightIndicateDirection), status: some(v.trafficLightStatus),
        q: some(v.qualityRecognitionTrafficLight), x: some(v.trafficLightPositionX), y: some(v.trafficLightPositionY), z: some(v.trafficLightPositionZ) };
    const what = [d.color, d.arrow, d.dir, d.status, d.q].join(), place = [d.x, d.y, d.z].join(), was = lights[id];
    if (was && was.what === what && (was.place === place || now - was.at < LIGHT_MOVE_MS)) return;
    lights[id] = { what: what, place: place, at: now }; lightLine(d);
};
// 1.11.0: the turns the stock cluster and HUD are given (Android Auto's too). Left out: where things are (coordinates, road links) and what a destination is.
const NAV_DROP = /^(roadlinks|poi|poiId|chargingInfo|sourceId|trafficSegmentsInfo|serviceIconHandles|cost|uid)$/;
function dropPlaces(v) {
    if (Array.isArray(v)) return v.map(dropPlaces); if (!v || typeof v !== 'object') return v;
    const o = {}; Object.keys(v).forEach((k) => { if (!NAV_DROP.test(k)) o[k] = k === 'destinationManeuver' && v[k] && typeof v[k] === 'object' ? { formattedDistance: v[k].formattedDistance, position: v[k].position } : dropPlaces(v[k]); }); return o;
}
// 1.10.0: values cut down before anything is written
const PICK = { 'Nav.GuidanceEventList.viewsChanged': dropPlaces, 'Pos.rawPositionData': (v) => ({ fix: some((v || {}).fixType), position: !!(v && v.position) }) };
// Event groups: on the 2026-12-02 parked probe (Cluster Redline) every FASuS value that came was in event group 1 and
// none of group 2 (where the longitudinal guidance is). The counts per group go to the log every 5 min and to the app,
// so a drive shows at once whether group 2 ever arrives on this car.
HOOKS['PT.dataDisplayGearboxSecure'] = (v) => { const g = v && v.dummy4; ctx.gear = typeof g === 'number' ? ({ 1: 'P', 2: 'R', 3: 'N', 4: 'D' })[g] || null : g || null; };   // 1.7.0
const groupOf = {};   // 'Tag.name' -> [groups]
function groupsOf(entry, n) {
    const f = (entry.fields && entry.fields[n]) || {}, e = (entry.events && entry.events[n]) || {};
    return (f.notifier && f.notifier.eventgroups) || (f.event && f.event.groups) || e.eventgroups || e.groups || [];
}
function groupCounts(tag) {
    const out = {};
    Object.keys(groupOf).forEach((k) => {
        if (k.indexOf(tag + '.') !== 0) return;
        const n = stats[k] ? stats[k].n : 0;
        (groupOf[k].length ? groupOf[k] : ['?']).forEach((g) => { out[g] = (out[g] || 0) + n; });
    });
    return out;
}
setInterval(() => { if (Object.keys(groupOf).some((k) => k.indexOf('FASuS.') === 0)) line('n', 'FASuS groups', groupCounts('FASuS')); }, 300000);

/* ------------------------------------------------------------------ small helpers */
function mkdirs(d) { try { fs.mkdirSync(d); } catch (e) { if (e.code === 'ENOENT') { mkdirs(path.dirname(d)); fs.mkdirSync(d); } else if (e.code !== 'EEXIST') throw e; } }
function exists(p) { try { fs.statSync(p); return true; } catch (e) { return false; } }
function sys(p) { return SYS ? path.join(SYS, p) : p; }
function rmrf(p) {
    let st; try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isDirectory()) { fs.readdirSync(p).forEach((n) => rmrf(path.join(p, n))); fs.rmdirSync(p); } else fs.unlinkSync(p);
}
function dirFiles(dir, re) {
    const out = [];
    try { fs.readdirSync(dir).filter((n) => re.test(n)).sort().forEach((n) => { try { out.push({ name: n, size: fs.statSync(path.join(dir, n)).size }); } catch (e) {} }); } catch (e) {}
    return out;
}
function prune(dir, re, max, keep) {   // oldest first (names sort by time)
    const files = dirFiles(dir, re);
    let total = files.reduce((a, f) => a + f.size, 0);
    for (let i = 0; i < files.length && total > max; i++) {
        if (keep && path.join(dir, files[i].name) === keep) continue;
        try { fs.unlinkSync(path.join(dir, files[i].name)); total -= files[i].size; } catch (e) {}
    }
}
function run(cmd, args, ms, cb) {
    cp.execFile(cmd, args, { timeout: ms, maxBuffer: 1 << 20, env: Object.assign({}, process.env, {
        WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY || 'wayland-0', XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || '/run/wayland' }) },
    (err, so, se) => cb(err, String(so || '') + String(se || '')));
}
function runSync(cmd, args, ms) {
    try { return String(cp.execFileSync(cmd, args, { stdio: 'pipe', timeout: ms || 15000 })); } catch (e) { return String((e.stdout || '') + (e.stderr || '') || e.message); }
}
function freeKB(dir) {
    try { const out = String(cp.execFileSync('df', ['-k', dir], { stdio: 'pipe', timeout: 3000 })); const m = /\n\S+\s+\d+\s+\d+\s+(\d+)/.exec(out); return m ? +m[1] : -1; } catch (e) { return -1; }
}
const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);   // UTC, e.g. 20261211-130627

/* ------------------------------------------------------------------ log files and sessions */
mkdirs(DATA); mkdirs(CENTER);
let session = null, sessionT0 = 0, file = null, fileSize = 0, part = 0, buf = [];
function newFile() {
    part++;
    // 1.4.0: parts numbered -01, -02 ... so names sort in time order (before, "-10" sorted before "-2" and the first file
    // last, so the size limit dropped the wrong parts)
    file = path.join(DATA, 'drive-' + session + '-' + (part < 10 ? '0' : '') + part + '.jsonl');
    fileSize = 0;
    prune(DATA, /^drive-.*\.jsonl$/, LOG_TOTAL, file);
}
function newSession(why) {
    flush();
    const now = new Date();
    session = stamp(now); sessionT0 = now.getTime(); part = 0;
    newFile();
    line('start', 'ker-log', VERSION, { wall: now.toISOString(), why: why });
}
function flush() {
    if (!buf.length || !file) return;
    const s = buf.join(''); buf = [];
    try { fs.appendFileSync(file, s); fileSize += Buffer.byteLength(s); } catch (e) {}
    if (fileSize > FILE_MAX) newFile();
}
const ctx = { spd: null, guiding: false };
function line(kind, s, v, extra) {
    const o = { t: Date.now() - sessionT0, k: kind, s: s };
    if (v !== undefined) o.v = v;
    if (kind === 'v' && ctx.spd !== null) o.spd = ctx.spd;
    if (extra) Object.keys(extra).forEach((k) => { o[k] = extra[k]; });
    buf.push(JSON.stringify(o) + '\n');
}
function note(msg) { line('n', 'ker-log', msg); }
newSession('boot');
setInterval(flush, 2000);
// a sleeping head unit keeps this process: a long gap between ticks starts a new session (files per drive)
let lastTick = Date.now();
setInterval(() => {
    const now = Date.now();
    if (now - lastTick > WAKE_GAP_MS) { newSession('wake'); scheduleUsb(USB_FIRST_MS, 'wake'); }
    lastTick = now;
}, 30000);
setInterval(() => line('w', 'clock', new Date().toISOString()), 300000);
const stop = () => { line('stop', 'ker-log', VERSION, { wall: new Date().toISOString() }); flush(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.on('uncaughtException', (e) => { note('uncaught: ' + (e && e.stack || e)); flush(); });

/* ------------------------------------------------------------------ values */
// CRC / alive counter / checksum fields change on every message; they carry nothing for us and made 3/4 of the 0.6.2 log.
const COUNTER = /^(crc|aliv|chl)/i;
// 1.4.0: header fields of the environment model lists that change on every message (top level only)
const HEADER = /^(counter|timestamp|dataID|length)$/;
function plain(v, depth) {
    depth = depth || 0;
    if (Buffer.isBuffer(v)) return v.toString('hex');
    if (Array.isArray(v)) return v.map((x) => plain(x, depth + 1));
    const kind = v && typeof v === 'object' ? Object.prototype.toString.call(v) : '';
    if (kind === '[object Map]') { const o = {}; v.forEach((x, k) => { o[String(k)] = plain(x, depth + 1); }); return o; }      // 1.11.0: the car's map types
    if (kind === '[object Set]') { const a = []; v.forEach((x) => a.push(plain(x, depth + 1))); return a; }
    if (v && typeof v === 'object') {
        const o = {}, n = typeof v.numberOfObjects === 'number' ? v.numberOfObjects : -1;
        Object.keys(v).forEach((k) => {
            if (COUNTER.test(k) || (depth === 0 && HEADER.test(k))) return;
            let x = v[k];
            if (n >= 0 && Array.isArray(x) && x.length > n) x = x.slice(0, n);   // empty object slots
            o[k] = plain(x, depth + 1);
        });
        return o;
    }
    if (typeof v === 'number' && !Number.isInteger(v)) return Math.round(v * 100) / 100;   // camera floats: cm is plenty
    return v;
}
function speedOf(v) {   // the vehicle speed as a plain number (the counter used to be taken for it)
    if (typeof v === 'number') return v;
    if (v && typeof v === 'object') {
        if (typeof v.speedVehicleCentreOfGravity === 'number') return v.speedVehicleCentreOfGravity;
        const k = Object.keys(v).find((x) => typeof v[x] === 'number');
        if (k) return v[k];
    }
    return null;
}
const stats = {};
function recorder(name, mode, big) {
    const st = stats[name] = { n: 0, logged: 0, last: null };
    const hook = HOOKS[name];
    let pending = null, timer = null, lastAt = 0;
    const emit = (val, key) => {
        st.logged++; st.last = key; line('v', name, val); lastAt = Date.now();
        // 1.5.0: a big value in an interface recorded whole for the ACC search: one line every 10 s at most
        if (big && key.length > ACC_BIG && (mode === 'all' || mode < ACC_BIG_MS)) { mode = ACC_BIG_MS; note(name + ': big value, one line every 10 s'); }
    };
    return (raw) => {
        st.n++;
        let val; try { val = plain(raw); if (PICK[name]) val = PICK[name](val); } catch (e) { val = PICK[name] ? null : String(raw); }
        let key; try { key = JSON.stringify(val); } catch (e) { key = String(val); }
        if (name === 'Speed.vehicleSpeed') ctx.spd = speedOf(val);
        if (hook) hook(val);
        if (mode === 'all') { if (key !== st.last) emit(val, key); return; }
        if (key === st.last && !pending) return;
        const wait = mode - (Date.now() - lastAt);
        if (wait <= 0 && !timer) { pending = null; if (key !== st.last) emit(val, key); return; }
        pending = { val: val, key: key };
        if (!timer) timer = setTimeout(() => { timer = null; const p = pending; pending = null; if (p && p.key !== st.last) emit(p.val, p.key); }, Math.max(wait, 50));
    };
}
setInterval(() => {
    const s = {}; Object.keys(stats).forEach((k) => { if (stats[k].n) s[k] = stats[k].n + '/' + stats[k].logged; });
    line('sum', 'counts', s);
}, SUMMARY_MS);
function logged(re) { let n = 0; Object.keys(stats).forEach((k) => { if (re.test(k)) n += stats[k].logged; }); return n; }

/* ------------------------------------------------------------------ centre screen (JPEG) */
// For the Naver speed limit / camera sign samples and the map position. winston-grabber writes raw RGBA;
// jpeg.js turns it into a JPEG in a child process (lowest priority), so the signal recording never waits.
let centerBusy = false, centerSig = null, centerCount = 0, centerLastAt = 0, centerNote = '';
function moving() { return ctx.spd === null ? true : ctx.spd > 0; }   // speed unknown: take it (repeats are dropped)
function sigOf(b) { let h = 0; for (let i = 0; i < b.length; i += 997) h = (h * 31 + b[i]) | 0; return h + ':' + b.length; }
const DIMS = [[1920, 720], [1920, 480], [1280, 480], [1920, 1080], [1280, 720]];
function centerShot() {
    if (!centerOn) { centerNote = 'off'; return; }
    if (centerBusy || !moving()) return;
    const kb = freeKB(ROOT);
    if (kb >= 0 && kb < FREE_MIN_KB) { centerNote = 'low space'; return; }
    centerBusy = true;
    const tmp = path.join(CENTER, '.scr.rgb');
    run(GRABBER, ['-s', 'center', '-n', '1', tmp], 8000, (err, out) => {
        let b = null; try { b = fs.readFileSync(tmp); } catch (e) {}
        const done = (msg) => { try { fs.unlinkSync(tmp); } catch (e) {} if (msg) centerNote = msg; centerBusy = false; };
        if (!b || !b.length) { if (!centerCount) note('centre grab failed: ' + String(out || (err && err.message)).trim().slice(0, 200)); return done('grab failed'); }
        const d = DIMS.find((x) => x[0] * x[1] * 4 === b.length);
        if (!d) { note('centre grab: unknown size ' + b.length); return done('unknown size'); }
        const sig = sigOf(b);
        if (sig === centerSig) return done('');
        centerSig = sig;
        const name = 'scr-' + stamp(new Date()) + '.jpg';
        // 1.4.0: the car has no 'nice' program (1.3.0: "spawn nice ENOENT", no screen saved); node runs it, lowered after start
        const child = cp.execFile(process.execPath, [path.join(__dirname, 'jpeg.js'), tmp, String(d[0]), String(d[1]), path.join(CENTER, name), String(JPEG_QUALITY)],
            { timeout: 60000 }, (e2, so) => {
                if (e2) { note('jpeg failed: ' + String(e2.message).slice(0, 200)); return done('jpeg failed'); }
                centerCount++; centerLastAt = Date.now();
                line('scr', name, { dims: d[0] + 'x' + d[1], bytes: +String(so).trim() || 0 });
                prune(CENTER, /^scr-.*\.jpg$/, CENTER_TOTAL);
                done('');
            });
        try { require('os').setPriority(child.pid, 19); } catch (e) {}
    });
}
// leftovers of an interrupted encode
try { fs.readdirSync(CENTER).filter((n) => /\.part$|^\.scr/.test(n)).forEach((n) => fs.unlinkSync(path.join(CENTER, n))); } catch (e) {}
let centerAskedAt = 0;
function centerTick() { if (Date.now() - centerAskedAt < (ctx.guiding ? CENTER_GUIDE_MS : CENTER_EVERY_MS) - 20) return; centerAskedAt = Date.now(); centerShot(); }
setTimeout(() => { centerTick(); setInterval(centerTick, Math.min(1000, CENTER_GUIDE_MS)); }, CENTER_FIRST_MS);

/* ------------------------------------------------------------------ USB */
function usbSticks() {
    const out = [];
    try {
        fs.readFileSync(MOUNTS, 'utf8').split('\n').forEach((l) => {
            const f = l.split(' '); if (f.length < 4 || f[0].indexOf('/dev/sd') !== 0 || f[1] === '/') return;   // real USB disks only
            const mp = f[1].replace(/\\([0-7]{3})/g, (m, o) => String.fromCharCode(parseInt(o, 8)));
            if (!out.some((x) => x.mp === mp)) out.push({ mp: mp, ro: (',' + f[3] + ',').indexOf(',ro,') >= 0 });
        });
    } catch (e) {}
    return out;
}
function writeFile(dst, data) {
    mkdirs(path.dirname(dst));
    const fd = fs.openSync(dst, 'w');
    fs.writeSync(fd, data, 0, data.length, 0); fs.fsyncSync(fd); fs.closeSync(fd);
    if (fs.statSync(dst).size !== data.length) throw new Error('size mismatch ' + dst);
}
// one stick at a time, read-write only for the job (the head unit mounts sticks read-only), then read-only again
function withStick(st, job) {
    let remounted = false;
    try {
        if (st.ro) { cp.execFileSync('mount', ['-o', 'remount,rw', st.mp], { stdio: 'pipe', timeout: 15000 }); remounted = true; }
        return job(st.mp);
    } finally {
        if (remounted) { try { cp.execFileSync('sync'); } catch (e) {} try { cp.execFileSync('mount', ['-o', 'remount,ro', st.mp], { stdio: 'pipe', timeout: 15000 }); } catch (e) {} }
    }
}
// copies what differs (by size), removes on the stick what the car no longer has (unless keep); returns { n, total, ok, removed }
function mirror(srcDir, dstDir, re, keep) {
    const src = dirFiles(srcDir, re), have = {};
    mkdirs(dstDir);
    dirFiles(dstDir, re).forEach((f) => { have[f.name] = f.size; });
    let n = 0, removed = 0;
    src.forEach((f) => { if (have[f.name] !== f.size) { writeFile(path.join(dstDir, f.name), fs.readFileSync(path.join(srcDir, f.name))); n++; } });
    if (!keep) Object.keys(have).forEach((name) => { if (!src.some((f) => f.name === name)) { try { fs.unlinkSync(path.join(dstDir, name)); removed++; } catch (e) {} } });
    let ok = 0; src.forEach((f) => { try { if (fs.statSync(path.join(dstDir, f.name)).size === f.size) ok++; } catch (e) {} });
    return { n: n, total: src.length, ok: ok, removed: removed };
}
// the other apps' logs and settings (small), so one copy brings everything
const APP_FILES = [
    ['/var/opt/ker-ambient/log/ambient.log', 'ambient/ambient.log'], ['/var/opt/ker-ambient/log/ambient.log.1', 'ambient/ambient.log.1'],
    ['/var/opt/ker-ambient/results.txt', 'ambient/results.txt'], ['/var/opt/ker-ambient/config.json', 'ambient/config.json'],
    ['/var/opt/ker-cluster/status.txt', 'cluster/status.txt'], ['/var/opt/ker-cluster/log/cluster.log', 'cluster/cluster.log'],
    ['/var/opt/ker-cluster/log/cluster.log.1', 'cluster/cluster.log.1'],
    ['/var/opt/ker-hud/log/hud.log', 'hud/hud.log'], ['/var/opt/ker-hud/log/hud.log.1', 'hud/hud.log.1'],   // 1.9.0
    ['/var/opt/ker-aa-map/mirror.log', 'aa-map/mirror.log'], ['/var/opt/ker-aa-map/mirror.log.1', 'aa-map/mirror.log.1'],
    ['/var/opt/ker-aa-map/user-region.json', 'aa-map/user-region.json']
];
const APP_MAX = 8 * 1024 * 1024;
function copyApps(base) {
    let n = 0;
    APP_FILES.forEach((a) => {
        try { const b = fs.readFileSync(sys(a[0])); if (b.length <= APP_MAX) { writeFile(path.join(base, 'apps', a[1]), b); n++; } } catch (e) {}
    });
    return n;
}
function statusText() {
    const s = statusObj();
    return ['ker-log ' + VERSION + ', ' + new Date().toISOString() + ' (UTC)', 'session ' + session + ', up ' + s.upSec + ' s',
        'services up: ' + s.services.up + '/' + s.services.total + (s.services.down.length ? ' (not up: ' + s.services.down.join(', ') + ')' : ''),
        'signals: ' + JSON.stringify(s.signals), 'centre screens: ' + s.center.n + ' (' + Math.round(s.center.bytes / 1024) + ' KB) ' + (centerNote || ''),
        'logs: ' + s.logs.n + ' (' + Math.round(s.logs.bytes / 1024) + ' KB)', 'installed in /var/opt: ' + ls(sys('/var/opt'))].join('\n') + '\n';
}
let last = null, busy = null;
function finish(what, ok, text) { last = { at: Date.now(), what: what, ok: ok, text: text }; line('usb', what, text, { ok: ok }); flush(); }
function usbCopy(why) {
    const sticks = usbSticks();
    if (!sticks.length) { if (why === 'button') finish('copy', false, 'no USB stick'); return; }
    flush();
    const st = sticks[0];
    try {
        const r = withStick(st, (mp) => {
            const base = path.join(mp, USB_DIR);
            const a = mirror(DATA, path.join(base, 'logs'), /^drive-.*\.jsonl$/, true);
            prune(path.join(base, 'logs'), /^drive-.*\.jsonl$/, USB_LOG_MAX);
            const b = mirror(CENTER, path.join(base, 'center'), /^scr-.*\.jpg$/);
            mirror(DIAGDIR, path.join(base, 'diag'), /^diag-.*\.json$/);
            const c = copyApps(base);
            writeFile(path.join(base, 'status.txt'), Buffer.from(statusText(), 'utf8'));
            return { a: a, b: b, c: c, old: OLD_DIRS.filter((d) => exists(path.join(mp, d))) };
        });
        const good = r.a.ok === r.a.total && r.b.ok === r.b.total;
        finish('copy', good, 'logs ' + r.a.ok + '/' + r.a.total + ', screens ' + r.b.ok + '/' + r.b.total + ', app files ' + r.c + (good ? '' : ' - NOT all on USB'));
    } catch (e) { finish('copy', false, 'failed: ' + String(e.stderr || e.message).split('\n')[0]); }
}
let usbTimer = null;
function scheduleUsb(ms, why) { clearTimeout(usbTimer); usbTimer = setTimeout(() => { if (!busy) usbCopy(why); }, ms); }
scheduleUsb(USB_FIRST_MS, 'start');
setInterval(() => { if (!busy) usbCopy('every10min'); }, USB_EVERY_MS);

/* ------------------------------------------------------------------ full export (car information) */
function ls(dir, re) { try { return fs.readdirSync(dir).filter((n) => !re || re.test(n)).sort().join(', '); } catch (e) { return '(' + e.code + ')'; } }
function hmiListing() {
    const ROOTS = ['/mnt/dataro/data/hmi', '/mnt/dataro/data/hmi8', '/opt/hmi', '/usr/share/hmi'];
    const KEY = /acc|cruise|assist|kombi|cluster|driving|dcc|ldm|distance/i, lines = [], hits = [], seen = {};
    function walk(dir, depth) {
        if (lines.length >= 60000 || depth > 7 || seen[dir]) return;
        seen[dir] = true;
        let names; try { names = fs.readdirSync(dir).sort(); } catch (e) { lines.push(dir + '/  (' + e.code + ')'); return; }
        names.forEach((n) => {
            if (lines.length >= 60000) return;
            const p = path.join(dir, n); let st; try { st = fs.lstatSync(p); } catch (e) { return; }
            if (st.isSymbolicLink()) lines.push(p + ' -> link');
            else if (st.isDirectory()) { lines.push(p + '/'); walk(p, depth + 1); }
            else { lines.push(p + '  ' + st.size); if (KEY.test(n)) hits.push(p + '  ' + st.size); }
        });
    }
    ROOTS.forEach((r) => { if (exists(sys(r))) walk(sys(r), 0); else lines.push(r + '/  (missing)'); });
    return { all: lines.join('\n') + '\n', hits: hits.join('\n') + '\n' };
}
function treeFiles(root, prefix, out) {
    (function walk(dir, rel) {
        let list; try { list = fs.readdirSync(dir).sort(); } catch (e) { return; }
        list.forEach((n) => {
            const p = path.join(dir, n); let st; try { st = fs.lstatSync(p); } catch (e) { return; }
            if (st.isDirectory()) walk(p, rel + n + '/'); else if (st.isFile() && st.size <= APP_MAX) out.push([prefix + rel + n, fs.readFileSync(p)]);
        });
    })(root, '');
}
const FULL_COPY = [['/etc/oap/someip/someip-interfaces.json', 'someip-interfaces.json'], ['/etc/os-release', 'os-release.txt'],
    ['/etc/version', 'etc-version.txt'], ['/etc/sw_version', 'etc-sw_version.txt'], ['/etc/build', 'etc-build.txt'],
    ['/var/opt/iteriodev-turnview/turnview.log', 'turnview.log'], ['/var/opt/iteriodev-turnview/settings.json', 'turnview-settings.json']];
const JOURNALS = ['ker-ambient', 'ker-cluster', 'ker-aa-map', 'cluster-render', 'carplay-map', 'ker-log'];
function fullExport(done) {
    // the camera check takes up to 40 s in its own process; everything else is quick
    cp.execFile(process.execPath, [path.join(__dirname, 'camprobe.js')], { timeout: 45000, maxBuffer: 4 << 20 }, (err, so) => {
        const files = [];
        files.push(['camera-probe.json', Buffer.from((String(so || '').trim().split('\n').pop() || (err ? String(err.message) : '')) + '\n', 'utf8')]);
        FULL_COPY.forEach((c) => { try { const b = fs.readFileSync(sys(c[0])); if (b.length <= 20 * 1024 * 1024) files.push([c[1], b]); } catch (e) {} });
        files.push(['diagnostics.txt', Buffer.from(['ker-log ' + VERSION + ' full export, ' + new Date().toISOString(),
            'iDrive 7 MainApp: ' + exists('/usr/lib/oap-mainapp') + ', iDrive 8 MainApp: ' + exists('/usr/lib/oap-mainapp21'),
            'camera / AVB libraries: ' + ls('/usr/lib', /ias|avb|media_transport|camera|mfx|libva/i),
            'programs (camera/video/grab): ' + ls('/usr/bin', /cam|avb|video|winston|grab/i),
            'installed in /var/opt: ' + ls(sys('/var/opt')), '/etc version files: ' + ls(sys('/etc'), /version|build|release|variant/i)].join('\n') + '\n', 'utf8')]);
        const hl = hmiListing();
        files.push(['acc-catalog.txt', Buffer.from(accCatalog(), 'utf8')]);
        files.push(['hmi-files.txt', Buffer.from(hl.all, 'utf8')], ['hmi-files-acc-cluster.txt', Buffer.from(hl.hits, 'utf8')]);
        treeFiles(sys('/mnt/dataro/data/hmi/bmw/id7/widgetasset/sichtabsicht'), 'stock-acc-graphics/', files);
        JOURNALS.forEach((u) => files.push(['journal/' + u + '.txt', Buffer.from(runSync('journalctl', ['-u', u + '.service', '-n', '300', '--no-pager', '-o', 'short-iso']), 'utf8')]));
        done(files);
    });
}
function usbFull() {
    const sticks = usbSticks();
    if (!sticks.length) { finish('full', false, 'no USB stick'); busy = null; return; }
    fullExport((files) => {
        try {
            withStick(sticks[0], (mp) => {
                const base = path.join(mp, USB_DIR, 'car-info');
                rmrf(base);
                files.forEach((f) => writeFile(path.join(base, f[0]), f[1]));
            });
            busy = null;
            usbCopy('full');   // and the logs with it
            const bytes = files.reduce((a, f) => a + f[1].length, 0);
            finish('full', true, files.length + ' files (' + (bytes / 1048576).toFixed(1) + ' MB) to ker-log/car-info');
        } catch (e) { busy = null; finish('full', false, 'failed: ' + String(e.stderr || e.message).split('\n')[0]); }
    });
}
function usbCleanOld() {
    const sticks = usbSticks();
    if (!sticks.length) return finish('clean', false, 'no USB stick');
    try {
        const gone = withStick(sticks[0], (mp) => OLD_DIRS.filter((d) => { const p = path.join(mp, d); if (!exists(p)) return false; rmrf(p); return true; }));
        finish('clean', true, gone.length ? 'removed ' + gone.join(', ') : 'nothing to remove');
    } catch (e) { finish('clean', false, 'failed: ' + String(e.stderr || e.message).split('\n')[0]); }
}

/* ------------------------------------------------------------------ diagnostic reads (1.7.0, diag.js) */
function diagLink() {   // the head unit's diagnostic transport; made at the first button press, never before
    if (!someip || !db) return Promise.reject(new Error('SOME/IP 없음'));
    const I = db.interfaces || db;
    if (!I[DG.IFACE]) return Promise.reject(new Error('진단 서비스가 카탈로그에 없음'));
    let cfg;
    if (process.env.KER_LOG_DIAG_FAKE) cfg = I[DG.IFACE];
    else {
        if (!gen) gen = loadGenerator();
        const one = { proxies: {}, providers: {} };
        one.proxies[DG.IFACE] = { instances: DG.INST, methods: ['sendTasuRequest'], broadcasts: ['sendTasuResponse'] };
        const out = gen.generate(db, one); cfg = out[DG.IFACE] || out[Object.keys(out)[0]];
    }
    return tick(() => withTimeout(someip.buildProxy(cfg, DG.INST).then((p) => p.init().then(() => p)), 20000, 'init')).then((p) => ({
        call: (m, params, ms) => tick(() => p.callMethod(m, params, ms)),
        onEvent: (name, fn) => tick(() => p.subscribe({ name: name, onReceive: fn })).catch((e) => note('diag subscribe: ' + (e && e.message || e)))
    }));
}
const DG = require('./diag');
const diag = new DG.Diag({ dir: DIAGDIR, log: note, line: (n, v) => line('v', n, v), connect: diagLink, changed: () => {},
    parked: () => (ctx.gear !== 'P' ? 'P단에서만 할 수 있음 (지금 ' + (ctx.gear || '기어 모름') + ')' : ctx.spd > 0 ? '차가 움직이는 중' : '') });

/* ------------------------------------------------------------------ control socket */
//   app -> ker-log  {"cmd":"status"} | {"cmd":"copy"} | {"cmd":"full"} | {"cmd":"cleanOld"} | {"cmd":"center","on":true|false}
//                  | {"cmd":"diagCheck"} (start / stop) | {"cmd":"diagWatch","on":true|false}   (1.7.0)
//   ker-log -> app  {"ev":"status", ...} on connect, after each command and every 2 s
const svc = {};   // tag -> 'up' | 'down' | 'off'
function accStatus() {   // 1.6.0: the decoded ACC for the app (null values = not received / not filled)
    const s = accLive.state, g = groupCounts('FASuS');
    return { n: accLive.n, agoSec: accLive.at ? Math.round((Date.now() - accLive.at) / 1000) : null,
        on: s ? s.on : null, fn: s ? s.fn : null, set: s ? s.set : null, gap: s ? s.gap : null,
        offer: accLive.suggest ? accLive.suggest.offer : null, fasusUp: svc.FASuS === 'up', fasusG1: g['1'] || 0, fasusG2: g['2'] || 0, hud: hudAccStatus() };
}
function statusObj() {
    const sum = (a) => ({ n: a.length, bytes: a.reduce((x, f) => x + f.size, 0) });
    const tags = Object.keys(svc), up = tags.filter((t) => svc[t] === 'up');
    const usb = usbSticks().map((st) => ({ mp: st.mp, ro: st.ro, freeMB: Math.round(freeKB(st.mp) / 1024),
        old: OLD_DIRS.filter((d) => exists(path.join(st.mp, d))) }));
    const signals = {}; Object.keys(KEY_SIGNALS).forEach((k) => { signals[k] = logged(KEY_SIGNALS[k]); });
    return { ev: 'status', version: VERSION, upSec: Math.round((Date.now() - sessionT0) / 1000), session: session,
        services: { up: up.length, total: tags.length, down: tags.filter((t) => svc[t] !== 'up') },
        logs: sum(dirFiles(DATA, /^drive-.*\.jsonl$/)), center: sum(dirFiles(CENTER, /^scr-.*\.jpg$/)),
        centerAgoSec: centerLastAt ? Math.round((Date.now() - centerLastAt) / 1000) : null, centerNote: centerNote, centerOn: centerOn,
        limitsMB: { logs: LOG_TOTAL >> 20, center: CENTER_TOTAL >> 20, usbLogs: USB_LOG_MAX >> 20 }, signals: signals, usb: usb, busy: busy, acc: accStatus(), diag: diag.status(),
        last: last ? Object.assign({ agoSec: Math.round((Date.now() - last.at) / 1000) }, last) : null };
}
(function startControl() {
    const net = require('net');
    const clients = new Set();
    const send = (sock, obj) => { try { sock.write(JSON.stringify(obj) + '\n'); } catch (e) {} };
    const sendAll = () => { if (clients.size) { const s = statusObj(); clients.forEach((c) => send(c, s)); } };
    const job = (name, fn) => {
        if (busy) return;
        busy = name; sendAll();
        setTimeout(() => {
            try { fn(); } catch (e) { finish(name, false, 'failed: ' + e.message); }
            if (name !== 'full') busy = null;   // the full export ends itself (it waits for the camera check)
            sendAll();
        }, 100);
    };
    mkdirs(path.dirname(CTL));
    try { fs.unlinkSync(CTL); } catch (e) {}
    const srv = net.createServer((sock) => {
        clients.add(sock);
        sock.on('error', () => {}); sock.on('close', () => clients.delete(sock));
        let b = '';
        sock.on('data', (d) => {
            b += d.toString('utf8'); let i;
            while ((i = b.indexOf('\n')) >= 0) {
                const l = b.slice(0, i).trim(); b = b.slice(i + 1);
                if (!l) continue;
                let m; try { m = JSON.parse(l); } catch (e) { continue; }
                if (m.cmd === 'copy') { note('app: copy'); job('copy', () => usbCopy('button')); }
                else if (m.cmd === 'full') { note('app: full export'); job('full', usbFull); }
                else if (m.cmd === 'cleanOld') { note('app: remove old folders'); job('clean', usbCleanOld); }
                else if (m.cmd === 'diagCheck') { if (diag.job) { note('app: diagnostic check stop'); diag.stop(); } else { note('app: diagnostic check'); diag.check(); } sendAll(); }
                else if (m.cmd === 'diagWatch' && typeof m.on === 'boolean') { note('app: ACC value watch ' + (m.on ? 'on' : 'off')); diag.watch(m.on); sendAll(); }
                else if (m.cmd === 'center' && typeof m.on === 'boolean') {
                    centerOn = m.on; saveSettings(); centerNote = centerOn ? '' : 'off';
                    note('app: centre screen ' + (centerOn ? 'on' : 'off')); sendAll();
                }
                else send(sock, statusObj());
            }
        });
        send(sock, statusObj());
    });
    srv.on('error', (e) => note('control: ' + (e && e.message || e)));
    srv.listen(CTL, () => {
        try {
            const g = (() => { try { const l = fs.readFileSync('/etc/group', 'utf8').split('\n').find((x) => x.indexOf('tm_oap_app:') === 0); return l ? parseInt(l.split(':')[2], 10) : -1; } catch (e) { return -1; } })();
            if (g >= 0) fs.chownSync(CTL, 0, g);
            fs.chmodSync(CTL, parseInt('660', 8));
        } catch (e) { note('control perm: ' + (e && e.message || e)); }
        note('control socket ' + CTL);
    });
    setInterval(sendAll, 2000);
})();

/* ------------------------------------------------------------------ SOME/IP */
let someip = null, db = null, gen = null;
try { someip = require(SOMEIP_NODE); } catch (e) { note('no someip.node: ' + e.message); }
try { db = JSON.parse(fs.readFileSync(CATALOG, 'utf8')); } catch (e) { note('no catalog: ' + e.message); }
function loadGenerator() {
    const text = fs.readFileSync('/usr/lib/oap-mainapp/src/AppManagement/AppManagement.js', 'utf8');
    const m = /"someip-interfaces-generator\/IFConfigGenerator(?:\.js)?":(\d+)/.exec(text);
    const tail = /,\{\},\[\d+\]\)\s*;?\s*$/;
    if (!m || !tail.test(text)) throw new Error('generator not found');
    return new Function('require', 'return ' + text.replace(tail, ',{},[])'))(require)(m[1]);
}
function catalogEntry(id) {
    if (!db) return null;
    const I = db.interfaces || db;
    if (I[id]) return I[id];
    const short = id.split('.').pop();
    const k = Object.keys(I).find((x) => x.split('.').pop() === short && x.indexOf(id.split('.').slice(0, 3).join('.')) === 0);
    return k ? I[k] : null;
}
// BMW's IFConfigGenerator (from the MainApp bundle): fields go in as attributes, EVENTS as broadcasts.
// 0.6.2 and before passed the LCA event as an attribute, so the car's proxy did not know it ("Unknown event").
function configGenerated(w, entry, names) {
    if (!gen) gen = loadGenerator();
    const attrs = {}, casts = [];
    names.forEach((n) => { if (entry.events && entry.events[n]) casts.push(n); else attrs[n] = 's'; });
    const one = { proxies: {}, providers: {} };
    one.proxies[w.id] = { attributes: attrs, broadcasts: casts, instances: w.inst };
    const configs = gen.generate(db, one);
    return configs[w.id] || configs[Object.keys(configs)[0]];
}
function configDirect(entry) {   // the catalog's own description (works where it lists instances)
    const cfg = JSON.parse(JSON.stringify(entry));
    if (!cfg.methods) cfg.methods = {}; if (!cfg.fields) cfg.fields = {}; if (!cfg.events) cfg.events = {};
    return cfg;
}
let chain = Promise.resolve();
function tick(fn) { const r = chain.then(() => new Promise((res, rej) => setImmediate(() => { try { Promise.resolve(fn()).then(res, rej); } catch (e) { rej(e); } }))); chain = r.catch(() => {}); return r; }
function withTimeout(p, ms, what) { return Promise.race([p, new Promise((res, rej) => setTimeout(() => rej(new Error(what + ' timeout')), ms))]); }
function start(w, tries) {
    const entry = catalogEntry(w.id);
    if (!entry) { if (!tries) note(w.tag + ': not in the catalog'); return; }
    const instances = entry.instances || (db.instanceIDs && db.instanceIDs[w.id]) || {};
    w.inst = w.inst || Object.keys(instances)[0] || '1';
    const has = (n) => (entry.fields && entry.fields[n] && entry.fields[n].notifier) || (entry.events && entry.events[n]);   // notified names only
    if (w.all && !tries) {   // the interface whole: every notified name not listed, at most one line per w.all ms
        Object.keys(entry.fields || {}).concat(Object.keys(entry.events || {})).forEach((n) => { if (has(n) && !(n in w.names) && !(w.skip && w.skip.test(n))) w.names[n] = w.all; });
    }
    const names = Object.keys(w.names).filter(has);
    if (!tries) {
        const missing = Object.keys(w.names).filter((n) => !has(n));
        note(w.tag + ': service ' + entry.serviceId + ' inst ' + w.inst + ', ' + names.length + ' names' + (missing.length ? ', not in the car: ' + missing.join(',') : ''));
    }
    if (!names.length && !w.avail) { svc[w.tag] = 'off'; return; }
    if (!svc[w.tag]) svc[w.tag] = 'down';
    const ways = [['generator', () => configGenerated(w, entry, names)], ['direct', () => configDirect(entry)]];
    const tryWay = (i) => {
        if (i >= ways.length) { if (tries < 600) setTimeout(() => start(w, tries + 1), RETRY_MS); return; }
        let cfg; try { cfg = ways[i][1](); } catch (e) { if (!tries) note(w.tag + ' ' + ways[i][0] + ' config: ' + e.message); tryWay(i + 1); return; }
        tick(() => withTimeout(someip.buildProxy(cfg, w.inst).then((p) => p.init().then(() => p)), 20000, 'init')).then((p) => {
            line('up', w.tag, ways[i][0]);
            try { p.subscribeToAvailability((a) => { svc[w.tag] = a ? 'up' : 'down'; if (w.tag === 'AA' && !a) ctx.guiding = false; line('avail', w.tag, !!a); }); } catch (e) {}
            names.forEach((n) => {
                groupOf[w.tag + '.' + n] = groupsOf(entry, n);
                const rec = recorder(w.tag + '.' + n, w.names[n], w.big);
                tick(() => p.subscribe({ name: n, onReceive: rec })).catch((e) => note(w.tag + '.' + n + ' subscribe: ' + (e && e.message || e)));
            });
        }, (e) => { if (!tries || tries % 30 === 0) note(w.tag + ' ' + ways[i][0] + ': ' + (e && e.message || e)); tryWay(i + 1); });
    };
    tryWay(0);
}
if (someip && db) { discover(); WANT.forEach((w) => start(w, 0)); }
