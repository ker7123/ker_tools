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
    'Light.Indicators': [{ statusIndicateDirection: 'BEIDE_BLINKER_AUS' }, { statusIndicateDirection: 'BLINKER_LINKS_EIN' }, { statusIndicateDirection: 'BEIDE_BLINKER_AUS' }]
};
const TAGS = { SpeedAcceleration: 'Speed', BeltContactSeatOccupancy: 'Belt', Light: 'Light', LateralCollisionAvoidance: 'LCA', LaneBoundaries: 'Lane' };
module.exports = {
    buildProxy(cfg) {
        const tag = TAGS[cfg.name] || cfg.name;
        return Promise.resolve({
            init() { return Promise.resolve(); },
            subscribeToAvailability(cb) { setTimeout(() => cb(true), 10); },
            subscribe(o) {
                const vals = SCRIPT[tag + '.' + o.name] || [];
                vals.forEach((v, i) => setTimeout(() => o.onReceive(v), 50 + i * 20));
                return Promise.resolve();
            }
        });
    }
};
