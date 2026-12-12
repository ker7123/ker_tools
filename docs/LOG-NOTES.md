# Signal notes (2020 BMW G02 X4 M40i, MGU, iDrive 7)

Kept here since ker-log 1.0.0 (moved from aa_map_cluster/docs/DRIVE-LOG-NOTES.md, where the older history is).

## Log format (ker-log 1.0.0)
One JSON line per change: `{"t": ms since the session start, "k": kind, "s": "Tag.name", "v": value, "spd": speed}`.
Kinds: `start` (wall time UTC, why: boot / wake), `v` value, `up` service built, `avail`, `n` note, `sum` counts every 60 s
(`received/written`), `w` wall clock every 5 min, `scr` centre screen saved, `usb` copy / export result.
CRC, alive counter and checksum fields (`cRC…`, `alive…`, `aLIV…`, `cHL…`) are dropped before comparing and writing.
A new session (new file name) starts at boot and when the head unit wakes up after a sleep (> 2 min gap).

## Checked on the car (drive 2026-12-11, 22:06–22:45 KST)
- **Turn signals**: `Light.Indicators.statusIndicateDirection` = `BLINKER_LINKS_EIN` / `BLINKER_RECHTS_EIN` / `BEIDE_BLINKER_EIN` (hazards) /
  `BEIDE_BLINKER_AUS`. On / off only, no flash phase. About 1 s after switching on, `statusIndicateDirectionStop` = `SYNCHRONISATION`
  once (candidate for matching the cluster's flash phase; check with the phone video).
- **Drive mode**: `FES.statusFESVehicleDynamicSwitchHMI.actualValueModeDrivingExperience` = `ECO_PRO_EFFICIENT`, `COMFORT`, `COMFORT_PLUS`,
  `SPORT_INDIVIDUAL`, `SPORT_DYNAMIC`, `SPORT_EXPERT`. Each change arrives twice.
- **Auto Hold**: `VSM.StandStillFunction.statusAutoH` = `AUTOH_NICHT_AKTIVIERT` (off) / `AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG_NICHT` (on, not holding) /
  `AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG` (holding). Usable for the telltale a custom theme covers.
- **PDC / side protection**: FASuS and PDC distances arrive in the thousands while manoeuvring.
- **Lane change warning (LCA)**: not captured yet. 0.6.2 asked for the event as an attribute (`Unknown event
  'requestWarningSteeringWheelExteriorMirror'`), and the service never reported available. 1.0.0 asks for it as a broadcast.
  If it still stays silent while driving, the ambient app's BDC mirror read (D347) is the other way.

## Size of the 0.6.2 log (for comparison)
40 MB of text for one 39-min drive: seat belt 21 MB, gearbox display 6 MB, stand-still 3 MB — all counter changes only.
Plus about 250 bytes of speed object on every line. Centre screens 314 MB raw.
