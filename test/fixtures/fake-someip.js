// Test stand-in for /usr/lib/someip.node: every proxy comes up, reports available and sends a few values.
'use strict';
const SCRIPT = {
    'Speed.vehicleSpeed': [{ aliveSpeedVehicle: 1, speedVehicleCentreOfGravity: 0 }, { aliveSpeedVehicle: 2, speedVehicleCentreOfGravity: 0 },
        { aliveSpeedVehicle: 3, speedVehicleCentreOfGravity: 640 }],
    'Belt.StatusBeltContactSeatOccupying': [1, 2, 3, 4, 5].map((i) => ({ cRCStatusBeltContactSeatOccupying: i * 7, aliveCounterStatusBeltContactSeatOccupying: i,
        statusBeltBuckleSwitchDR: i < 5 ? 'SCHALTER_GURTSCHLOSS_NICHT_GESTECKT' : 'SCHALTER_GURTSCHLOSS_GESTECKT' })),
    'LaneKeepingAssistant.statusLaneKeeping': [{ state: 'AKTIV' }],
    'Lane.LaneMarkings': [{ left: 1 }],
    'DasVideo.dasVideoState': [{ state: 'IDLE' }, { state: 'STREAMING' }],
    'KeepDistanceObjectsLegacy.objects': [[{ id: 1, x: 30.5, y: -3.4, type: 'CAR' }]],
    // 1.4.0: header fields dropped, only numberOfObjects slots kept, floats rounded
    'ObjectRecognitionFrontCamera.ObjectPosition': [{ length: 1107, counter: 1, timestamp: 11, dataID: 7, numberOfObjects: 1,
        objectPositionInfo: [{ positionX: 30.151412963867188, positionY: 3.8510003089904785 }, { positionX: 0, positionY: 0 }, { positionX: 0, positionY: 0 }] },
        { length: 1107, counter: 2, timestamp: 12, dataID: 7, numberOfObjects: 1,
        objectPositionInfo: [{ positionX: 30.151412963867188, positionY: 3.8510003089904785 }, { positionX: 0, positionY: 0 }, { positionX: 0, positionY: 0 }] }],
    'ObjectRecognitionFrontCamera.ObjectPositionStandardDeviation': [{ numberOfObjects: 1, objectPositionStdDev: [{ standardDeviationPositionX: 0.66 }] }],
    // 1.5.0 ACC search
    'Speed.cruiseControlSetSpeed': [90, 100],
    'CruiseControlDisplay.statusSetSpeed': [{ setSpeed: 100 }, { setSpeed: 110 }],
    'CruiseControlDisplay.bigPicture': ['a'.repeat(5000), 'b'.repeat(5000), 'c'.repeat(5000)],
    'Misc.desiredSpeedACC': [{ speed: 80 }],
    'Misc.other': [{ x: 1 }],
    // 1.6.0 ACC decode: enums as the car's names (strings) or numbers; the counters change on every message
    'FASuS.displayDriverAssistenceSystemLongitudinalGuidance': [
        { cRCDisplayDriverAssistenceSystemLongitudinalGuidance: 1, aliveDisplayDriverAssistenceSystemLongitudinalGuidance: 1, displayXCC: 0,
            activeFunctionDriverAssistenceSystemLDM: 'KEINE_LAENGSDYNAMIKFUNKTION_AKTIV', displaySLD: 0, statusISA2: 'ISA_NICHT_AKTIV',
            displayGapChoiceMode: 'KEINE_ANFORDERUNG', displayHDC: 0, displayGapInformation: 'KEINE_ANZEIGE_DER_AI', displayGapChoice: 15,
            displayRequestSpeed: 15, valueRequestSpeed: 4095 },
        { cRCDisplayDriverAssistenceSystemLongitudinalGuidance: 2, aliveDisplayDriverAssistenceSystemLongitudinalGuidance: 2, displayXCC: 0,
            activeFunctionDriverAssistenceSystemLDM: 'KEINE_LAENGSDYNAMIKFUNKTION_AKTIV', displaySLD: 0, statusISA2: 'ISA_NICHT_AKTIV',
            displayGapChoiceMode: 'KEINE_ANFORDERUNG', displayHDC: 0, displayGapInformation: 'KEINE_ANZEIGE_DER_AI', displayGapChoice: 15,
            displayRequestSpeed: 15, valueRequestSpeed: 4095 },
        { cRCDisplayDriverAssistenceSystemLongitudinalGuidance: 3, aliveDisplayDriverAssistenceSystemLongitudinalGuidance: 3, displayXCC: 5,
            activeFunctionDriverAssistenceSystemLDM: 1, displaySLD: 0, statusISA2: 0, displayGapChoiceMode: 1, displayHDC: 0,
            displayGapInformation: 2, displayGapChoice: 3, displayRequestSpeed: 1, valueRequestSpeed: 110 }],
    'FASuS.displayForesight': [{ displayOperationTakeOverSuggestionSpeed: 'ANGEBOT_ZUR_ERHOEHUNG_DER_SETZGESCHWINDIGKEIT', displayTakeOverSuggestionSpeed: 1,
        displayValueOffsetSuggestionSpeed: 0, statusISA: 'ISA_AKTIV_MANUELL', displaySpeedForesight: '_120', displaySpeedForesightDistance: 40 }],
    // 1.8.0: ACC as the HUD shows it: off, on 110, the number goes quiet (kept), 120 with 3 bars, waiting; the speed changes on every message
    'DisplayDataServer.functionalLibraryData': [[10, 65535, 'LDM_OFF', 0], [11, 65535, 'LDM_OFF', 0], [12, 110, 'LDM_ACTIVE', 2], [13, 65535, 1, 2], [14, 120, 1, 3], [15, 65535, 'LDM_STANDBY', 0]]
        .map((a) => ({ speed: { kmH: a[0] }, cruiseCtrlSpeedHUD: a[1], ldmSymColor: a[2], statusLimiter: 'STATUS_INACTIVE',
            activeCruiseControl: { symbolACC: 'LDM_CAR_OFF', barsColorACC: 'LDM_OFF', accBarsHUD: a[3] }, trafficJamAssist: { steeringWheel: 'LDM_OFF', ldmHandsSymbol: 'LDM_HANDS_OFF' } })),
    // 1.8.0: the HUD menu: one box unticked (bit 12), then nothing, then the mode
    'KombiIF.statusHUDSelection': [{ mode: 'INDIVIDUAL', configurationHUD: { displayCheckbox: 143363 } }, { mode: 'INDIVIDUAL', configurationHUD: { displayCheckbox: 139267 } },
        { mode: 'INDIVIDUAL', configurationHUD: { displayCheckbox: 139267 } }, { mode: 'BERUHIGTER_MODUS', configurationHUD: { displayCheckbox: 139267 } }],
    // 1.9.0: guidance
    // 1.11.0: the views come as a Map, as from the car
    'GuidanceEventList.registeredViews': [['IC.RB.Main']],
    'GuidanceEventList.viewsChanged': [300, 290].map((m) => ({ content: { viewsContent: new Map([['IC.RB.Main', { configSequenceId: 1, eventsInView: [{ intersection: { uid: 5, direction: 'RIGHT', roadlinks: { value: 'secret' }, formattedDistance: { distance: String(m), unit: 'METER', rawDistance: m }, description: { elements: [{ text: '도봉로' }] } } }, { destinationManeuver: { position: 'LEFT', description: { elements: [{ text: 'secret' }] } } }] }]]) } })),
    'Guidance.nextIntersection': [{ distance: '300', unit: 'METER', rawDistance: 300 }, { distance: '300', unit: 'METER', rawDistance: 300 }],
    'Guidance.conclusiveDart': [{ maneuver: 'intersection' }], 'Guidance.destinationAddress': ['secret'],
    'AndroidAutoProjectedManager.projectedGuidanceActive': [false, true], 'AndroidAutoProjectedManager.projectedSpeechActive': [true],
    'RouteHelper.laneInfo': [{ lanes: 3 }], 'RouteHelper.guidanceDestination': ['secret'], 'RouteHelper.other': [1],
    // 1.10.0: two lights in turn (7 red, 9 green and then red), 7 comes nearer; no light (63) right after is not "gone" yet
    'TrafficLightRecognitionFrontCameraLegacy.RecognitionTrafficLightCamera': [[7, 0, 60], [9, 2, 61], [7, 0, 59], [9, 2, 61], [9, 0, 61], [63, 15, 255]]
        .map((a) => ({ trafficLightID: a[0], trafficLightPositionX: a[2], trafficLightPositionY: 3, trafficLightPositionZ: 5, trafficLightStatus: 1, trafficLightArrow: 0,
            trafficLightIndicateDirection: 0, trafficLightColor: a[1], qualityRecognitionTrafficLight: 2 })).concat([{ trafficLightID: 63, late: 1 }]),
    'TrafficSignRecognition.TrafficSignRecognition': [{ presentWithdrawalLimitSpeed: 1, presentClassLimitSpeed: 12 }],
    'Wiper.rainSensorWiperSpeed': [{ intensityRain: 3 }], 'TPMS.statusTyrePressure': [{ actualValuePressureTyreFLH: 24 }],
    'Positioning.rawPositionData': [{ fixType: 'FIX_3D', position: { latitude: 37.123456, longitude: 127.123456 } }], 'Positioning.currentLocation': ['secret'],
    'Powertrain.dataDisplayGearboxSecure': [{ dummy4: 'P' }],
    'Light.Indicators': [{ statusIndicateDirection: 'BEIDE_BLINKER_AUS' }, { statusIndicateDirection: 'BLINKER_LINKS_EIN' }, { statusIndicateDirection: 'BEIDE_BLINKER_AUS' }]
};
const TAGS = { SpeedAcceleration: 'Speed', BeltContactSeatOccupancy: 'Belt', Light: 'Light', LateralCollisionAvoidance: 'LCA', LaneBoundaries: 'Lane' };
module.exports = {
    buildProxy(cfg) {
        const tag = TAGS[cfg.name] || cfg.name;
        return Promise.resolve({
            init() { return Promise.resolve(); },
            subscribeToAvailability(cb) { setTimeout(() => cb(true), 10); },
            // 1.7.0: a car where only the cluster (0x60) answers diagnostic reads
            callMethod(m, q) {
                const d = Array.from(q.udsData), t = q.targetAddress === 0xDF ? 0x60 : q.targetAddress;
                const u = d[0] === 0xF1 && d[1] === 0x50 ? [0x62, 0xF1, 0x50, 1, 2, 3] : d[0] === 0xD0 && d[1] === 1 && d.length === 2 ? [0x62, 0xD0, 1, 9] : d[0] === 0xD0 && d[1] === 0 && d.length > 2 ? [0x62, 0xD0, 1, 9] : [0x7F, 0x22, 0x31];
                if (t === 0x60 && q.serviceID === 0x22 && this.tasu) setTimeout(() => this.tasu({ udsResponse: Buffer.from([0, 0, 0, 0, 0, 0, t, 0, 0].concat(u)), errorCode: 'NO_ERROR' }), 2);
                return Promise.resolve({ TasuErrorEnum: 'NO_ERROR' });
            },
            subscribe(o) {
                if (o.name === 'sendTasuResponse') this.tasu = o.onReceive;
                const vals = SCRIPT[tag + '.' + o.name] || [];
                // 1.7.0: the car stops when the test writes this file
                if (tag + '.' + o.name === 'Speed.vehicleSpeed' && process.env.FAKE_STOP_FILE) { const iv = setInterval(() => { if (require('fs').existsSync(process.env.FAKE_STOP_FILE)) { clearInterval(iv); o.onReceive({ aliveSpeedVehicle: 4, speedVehicleCentreOfGravity: 0 }); } }, 100); }
                vals.forEach((v, i) => setTimeout(() => o.onReceive(v), (v && v.late ? 1300 : 50) + i * 20));
                return Promise.resolve();
            }
        });
    }
};
