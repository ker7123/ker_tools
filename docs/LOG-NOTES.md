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

## 1.1.0 (2026-12-12): 계기판용 신호 추가

새로 기록하는 것 (모두 듣기만 함):
- **토크**: FES `statusActualValueTorque2.actualValueTorqueCrankshaft` (Cluster Redline 메모: 원시값 2047 = 0 Nm, 0.5 Nm 단위) → 계기판 토크·마력(토크×RPM)
- **연비 후보**: CDS2 `statusInjectionVolume`(분사량 → 순간 연비 계산 후보), KombiIF `statusBordcomputerAverage`(트립 평균), ResetLogic `currentConsumption`/`averageConsumption`/`statusCoastingIgr`, Efficiencytainment 회생, VehicleInformation `DataPowerTrain2`
- **오일 온도**: 이미 기록 중인 CDS `statusEngineTemperature.temperatureEngineOilDrive` (계기판은 지금 냉각수 `temperatureEngineDrive`를 씀)
- **가속도**: CDS2 가로·세로 가속도
- **핸들 각도**: SteeringAngle `ActualSteeringAngleDriver` (조향 보조 개입 확인용)
- **ACC**: AssistedDrivingViewFunctionInput `assistedDrivingViewFunctionInputIbVip` (상태, 따라가는 차, 거리)
- **차선 유지·조향 보조**: 이 차에서 어디로 오는지 모름 → FASuS·LaneBoundaries 전체, 그리고 카탈로그에서 이름이 Lateral/LaneKeep/LaneDeparture/SteeringAssist/HandsOn·Off/DrivingAssist/DriverAssist인 인터페이스를 모두 통째로 기록(이름당 1초에 한 줄까지). 찾은 목록은 로그의 `assist candidates:` 줄
- KER Log 앱 신호 줄에 `토크`, `보조`(차선·보조 후보 신호 수) 추가

### 다음 주행 때 해 볼 것 (구분 신호 필요 없음)

비상등으로 시험을 나눌 필요가 없어요. 분석 스크립트(`analyze.py`)가 차가 보내는 상태 변화(주행모드, 기어, 오토홀드,
ACC·차선 보조 상태, 타력 주행, 깜빡이, 정차)를 시간순 **Key moments** 표로 뽑고, 10초 이상 정차한 지점에서 구간을 자동으로 나눠요.
순서를 대충 지키기만 하면 되고, 깜빡 잊고 빼먹거나 순서가 바뀌어도 괜찮아요. 비상등을 켜도 예전처럼 구분 신호로 읽어요(선택).

1. 정차 중 RPM 올리기, 주행 중 한 번 강하게 가속 (토크·마력 확인)
2. 에코 프로로 주행하다 가속 페달 떼기 (타력 주행·보너스 거리·순간 연비)
3. ACC 켜고 앞차 따라가기 → 거리 단계 바꾸기 → 끄기
4. 차선 유지 보조(조향 보조) 켜기 → 차선 가까이 가서 핸들이 개입하는지 → 끄기. 핸들 잡으라는 경고가 뜨면 그 시점도
5. 계기판 KER Log 앱 화면에서 `토크`, `보조` 숫자가 0이 아닌지 확인

### 1.2.0: ID6.5 턴뷰용 카메라 경로 찾기

Turn View는 이 차에서 `ICAM2Proxy` 요청에 대답을 못 받고 `waiting`에 멈췄어요. 그래서 순정 카메라가 켜질 때 어떤 카메라·영상 서비스가
깨어나는지 듣기만 해요: ICAM2Proxy, CameraProxy, XView3D, CameraProvider, DasVideo, CameraPlayer 1·2, ParkCameraPlayer, NiViCameraPlayer,
VideoDisplayStatus, VideoBuffer (서비스가 뜨고 사라지는 것 + 알림 값). 카메라에 요청은 보내지 않아요.
턴뷰를 켤 조건 신호(깜빡이, 속도, 핸들 각도, 기어)는 이미 기록 중이에요.

주행 때 할 것 (순서 상관없음):
1. 후진 기어 넣기 → 후방 카메라 화면이 뜨면 몇 초 두기
2. 저속(약 15km/h 이하)에서 센터 콘솔의 카메라 버튼으로 전방·측면(파노라마) 카메라 켜기 → 끄기
3. 저속에서 깜빡이 켜고 회전 (순정 화면이 자동으로 바뀌는지도 봐 두기)

분석: report.md의 Key moments에서 `camera` 줄(서비스 available/gone, 상태 값)이 후진·카메라 버튼 시각과 겹치는지 보면 돼요.

### 1.3.0: 테슬라뷰(주변 차 표시) 후보

주변 차의 위치·종류·차선을 담은 물체 목록이 이 차에서 오는지 보려고, 차 신호 목록에서 dass / environmentalmodel / FASuS 아래
이름이 물체 목록처럼 보이는 인터페이스(`KeepDistanceObjectsLegacy` 등)를 자동으로 찾아 통째로 기록해요(이름마다 1초에 한 줄).
찾은 목록은 로그의 `object candidates:` 줄에 있어요. 듣기만 해요.

주행 때 할 것: 따로 없어요. 앞차가 있는 길, 옆 차선에 차가 많은 길(시내·고속)을 몇 분씩 달리면 충분해요.
분석: report.md 신호 표에서 `Obj.` 줄의 값에 여러 물체의 위치·차선이 바뀌며 들어오는지 봐요.

## 2026-12-12·13 주행 분석 (ker-drive-logger 0.6.2 + ker-log 1.3.0 + ker-ambient 로그)

### 깜빡이 (`Light.Indicators`, 확정)
- `statusIndicateDirection`: `BLINKER_LINKS_EIN` / `BLINKER_RECHTS_EIN` / `BEIDE_BLINKER_EIN`(비상등) / `BEIDE_BLINKER_AUS`
- `statusIndicateDirectionStop`: 켜는 순간 `NEUEN_BLINKTAKT_STARTEN`(새 박자 시작) → **약 0.64초 뒤**(59회 중앙값, 0.6~0.73) `SYNCHRONISATION` → 끌 때 `BLINKTAKT_LAEUFT_WEITER`.
  깜빡임마다 오는 값은 없음. 앱은 `NEUEN_BLINKTAKT_STARTEN` 시각에 박자를 시작하고 `SYNCHRONISATION`에서 한 번 맞추면 됨. 한 주기 ≈ 0.64초(분당 약 94회)
- `statusIndicateDirectionType`: `PERM_TURNIND` = 끝까지 젖혀서 계속, `NO_PERM_TURNIND` = 살짝 눌러 3번(컴포트). 컴포트 3번은 켜짐→꺼짐 1.5~1.6초
- `frequencyIndicateDirection`: `NORMAL_MINUS_BLINKTAKT`, `DOPPEL_MINUS_BLINK_MINUS_IMPULS`(문 잠금·열림 확인 깜빡임, 비상등 값으로 옴), `NICHT_BLINKEN`
- 레버 `Light.IndicatorSteeringColumn.operationColumnStalks`: 1 = 오른쪽 살짝, 2 = 오른쪽 끝까지, 4 = 왼쪽 살짝, 8 = 왼쪽 끝까지(추정), 0 = 놓음

### 측후방 (차선변경 경고)
- SOME/IP `LateralCollisionAvoidance`는 0.6.2·1.3.0 모두 끝까지 **서비스가 뜨지 않음** → 0건. 이 차에서는 이 길로 못 받는 것으로 봄
- **BDC D347 읽기(ker-ambient)는 동작**: `왼쪽/오른쪽` 값. 0 = 없음, **1 = 사각지대 차량(1단계)**, **2 = 그쪽 깜빡이까지(2단계)** — 2는 왼쪽 깜빡이 중 왼쪽 경고에서 1회 확인(2026-12-13 22:14 KST). 13일 주행 중 경고 13회

### 오토홀드·기어·기타 (확정)
- `VSM.StandStillFunction.statusAutoH`: `AUTOH_NICHT_AKTIVIERT` / `AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG_NICHT` / `AUTOH_AKTIVIERT_UND_HAELT_FAHRZEUG`
- `PT.dataDisplayGearboxSecure`: `dummy4` = P / R / N / D, `dummy1` = 단수(`_1_P_GANG` …, M 모드일 때), `dummy2` = `M_MINUS_PROGRAMM` / `S_MINUS_PROGRAMM`
- 후방 교차 경고 `FASuS.statusCrossTrafficAlert`: `displayWarningGraphicCTA` 2 + `warningAcousticCTA` 2 한 번 나옴

### 전방 카메라 물체 목록 (테슬라뷰 후보, 확정)
`de.bmw.environmentalmodel.ObjectRecognitionFrontCamera`가 주행 중 1초 안팎으로 옴:
`ObjectRecognition`(차·트럭·보행자 수, 종류, 같은 방향·차선 유지 여부), `ObjectPosition`(뒤 가운데 기준 X 앞쪽 m, Y 왼쪽 m),
`ObjectSensorSpecificFrontCamera`(내 차선·왼쪽·오른쪽 차선 비율 %). `Lane.LaneChange`는 `DRIVING_LANE_CHANGE_RIGHT`처럼 차선 변경을 알려 줌.
**앞쪽 카메라뿐** — 옆·뒤 레이더 목록(KeepDistanceObjectsLegacy 등)은 뜨지 않음.

### 엠비언트 명령 속도 (ker-ambient 로그)
조명 명령 1,145회: 중앙값 205ms, 90% 482ms, 최대 1.1초, 실패 3회(3초 시간 초과). 깜빡이 한 번(켜기+끄기)에 0.4~1초 걸려서
0.64초 주기를 명령마다 따라가기는 빠듯함.

### 차선 유지·조향 보조 (후보, 2026-12-13 남은 구간에서)
- 보조 상태를 직접 주는 서비스(`DisplayDriverAssistanceLateral`, `…Coordinated`, `StatusDriverAssistanceFunctions`, `SettingsDriverAssistanceFunctions`)는 끝까지 **뜨지 않음**
- 후보: `Steer.ActualSteeringAngleDriver.controlHandsOffRecognitionVehicleGuiding` — 평소 `HANDS_MINUS_OFF_SLEEPMODE`,
  가끔 `HANDS_MINUS_OFF_EINSCHALTEN`(핸즈오프 감지 켜짐). 22:08:43 58 km/h에서 3초, 22:09:04~22:09:44 37~40 km/h에서 몇 번
- 사용자 메모: 차선 유지 보조는 60 km/h 이상 자동으로 알고 있지만, 비머코드로 0 km/h부터 동작하게 바꿨을 수 있음 → 다음 주행에서
  60 km/h 이상으로 차선에 살짝 붙어 개입을 일으켜 이 값이 같이 바뀌는지 확인

### 에코 (2026-12-13 남은 구간에서)
- 에코 프로 전환 22:10:08 (`ECO_PRO_EFFICIENT`), 그 뒤 약 2분만 남음. 보너스 거리 자체로 보이는 값은 없음 (보너스가 있던 구간은 지워짐)
- `KombiIF.statusECORange.displayRangeECO`: 98~107 km, 컴포트에서도 옴, 일반 주행가능거리 `statusRangeTankStatus.range`(94~98)보다 7~9 km 큼
  → 에코 기준 주행가능거리로 봄. 보너스 = 둘의 차이일 수 있음 (계기판 보너스 숫자 사진과 비교 필요)
- `KombiIF.statusDrivingStyleDisplay`: `drivingBehaviourECOCategorie1~3` 0/1 + `…Status` `BLINKEND`/`NICHT_BLINKEND` (운전 습관 3칸으로 봄)
- `Eff.statusPowerRelativRecuperation.displayECOActualValuePowerRelativeRecuperation` 0/10 (회생), `FES.statusFESDisplay` ECO 속도 안내 130 km/h

### 1.4.1
- 센터 화면 캡처는 기본 꺼짐 (KER Log 앱 1.2.0의 버튼으로 켜고 끔, `/var/opt/ker-log/settings.json`)

## 1.5.0 (2026-12-14): ACC 서비스 찾기

ACC를 켤 때는 항상 차선 유지(핸들 보조)까지 함께 켬. HUD에는 설정 속도와, 가끔 설정 속도를 올리거나 낮추라는 표시(+/-를 누르면 제한속도로 맞춰짐)가 뜸.
지금까지 기록한 ADV `assistedDrivingViewFunctionInputIbVip`, FASuS `displayDriverAssistenceSystemLongitudinalGuidance`, TSD `displayDriverAssistanceLongitudinal`로는
설정 속도·거리 단계를 확인하지 못함 → 카탈로그 전체에서 ACC처럼 보이는 인터페이스(통째로, `Acc.` 태그)와 이름(그 이름만)을 찾아 기록.
목록은 로그 `acc candidates:` 줄과 전체 내보내기의 `car-info/acc-catalog.txt`.

### 다음 주행 때 할 것 (순서 상관없음, 구분 신호 필요 없음)
1. 시동 후 잠깐 정차한 채로 두기 (ACC 꺼진 상태의 값)
2. ACC + 핸들 보조 켜기 → 설정 속도를 **+ 로 몇 번, - 로 몇 번** (한 번 누를 때마다 1~2초 간격)
3. 거리 버튼으로 **거리 단계를 끝까지 한 바퀴**
4. HUD에 제한속도 맞추라는 표시가 뜨면 +/- 눌러 맞추기 (가능하면 그 시각 기억)
5. ACC 끄기 → 다시 켜기(재개)
6. 정차 후 USB를 꽂은 채로 KER Log 앱 **차량 정보까지 전체 내보내기** (acc-catalog.txt에 받은 값이 같이 들어감)

KER Log 앱 신호 줄의 `ACC` 숫자가 +/-를 누를 때 오르는지 보면 차에서 바로 확인 가능.
분석: report.md **ACC search** 표에서 값 종류가 적은 신호(2~30개)가 버튼을 누른 횟수만큼 바뀌었는지 보기.

## 1.6.0 (2026-12-15): ACC 해독 (후보, 실차 미확인)
- 출처: Cluster Redline probe-1.txt(2026-12-02)의 차 신호 설명. FASuS v1.3 `displayDriverAssistenceSystemLongitudinalGuidance` 이벤트 0x8002 그룹 2, 8바이트:
  cRC 8 · alive 4 · cHL 4 · `displayXCC` 12 · `activeFunctionDriverAssistenceSystemLDM` 4 (0 없음, 1 XCC_AKTIV, 2 HDC, 3 SLD) · `displaySLD` 4 · `statusISA2` 2 ·
  `displayGapChoiceMode` 2 (1 적응형 거리 단계) · `displayHDC` 2 · `displayGapInformation` 2 (2 표시 중) · `displayGapChoice` 4 · `displayRequestSpeed` 4 · `valueRequestSpeed` 12 (4095 = 값 없음)
- someip.node가 이름별로 풀어 주므로 비트 순서는 신경 쓸 필요 없음. 확인할 것은 단위(km/h 그대로인지)와 거리 단계 번호(1~4인지 0~3인지)
- 주차 probe에서 FASuS 그룹 1 값(측면 보호·PDC 거리)만 왔고 그룹 2(이 값, `controlConfigurationFAS`)는 0 → 주행 로그의 `FASuS groups` 줄로 확인
- HUD 속도 제안: `displayForesight.displayOperationTakeOverSuggestionSpeed` 1 = 내리기, 2 = 올리기 (+ `displayTakeOverSuggestionSpeed`, `statusISA`)
- ECO 보너스 후보: KombiIF `statusECORangeWon` (이름 = "ECO로 얻은 거리")

## 1.7.0 진단 읽기 (2026-12-16, 차에서 미확인)
- 12-15 주행: ACC를 켜고 속도·거리를 여러 번 바꿨지만 FASuS 그룹 2는 0건 → SOME/IP 경로 대신 진단(UDS)으로 찾음.
- 보내는 것은 서비스 0x22(읽기)뿐 (`diag.js` `allowed()`). 쓰기·세션 변경·루틴·리셋·고장 삭제 없음. 모든 모듈에 보내는 요청은 `22 F1 50` 하나.
- 움직이는 동안은 계기판(0x60)만 읽음. 레이더·SAS·카메라·브레이크는 P단 점검에서만.
- xDrive (idrive7-apps `xdrive.js`, MIT): DSC 0x29 `DBE1` 1 = 켜짐, 0 = 꺼짐. 트랜스퍼 케이스 LMV 0x19 `DB32` 앞축 토크(실제 s16, 자격, 요청 s16, 자격, Nm = 원시값 / 4). 요청 쪽 자격의 끝 바이트 위 두 비트가 모두 1이면 xDrive 꺼짐.
- 같은 자료에 G01 X3 M40i(DSC 0F2850, LMV 0F29E0)에서 xDrive를 껐다 켠 실측이 있음. 이 도구는 쓰지 않음. 이 차의 번호(`29.F150`, `19.F150`)가 같은지부터 확인.

## 1.8.0 HUD가 보여 주는 ACC, HUD 메뉴 설정값 (2026-12-31, 차에서 미확인)
- 1.5.0의 카탈로그 검색은 이름으로만 골라서 `de.bmw.infotainment.displaydataserver.DisplayDataServer`(필드 `functionalLibraryData`)를 놓쳤음. 1.8.0부터 이름을 정해 들음.
- 출처: nhocleopro/bmw-idrive7-apps (`hud_widgets/values.js`, `map_to/watch.js`; 사실만, 코드는 안 가져옴). 시험 차는 X3 G01 LCI, 일반 크루즈.
  그 차에서 확인된 것: `cruiseCtrlSpeedHUD`(설정 속도, 65535 = 없음, 몇 초만 오고 멈추기도 함), `ldmSymColor`(0 꺼짐, 1 작동, 3 대기).
  ACC 달린 차에서 확인 안 된 것: `activeCruiseControl.accBarsHUD`·`symbolACC`·`barsColorACC`, `trafficJamAssist.steeringWheel`·`ldmHandsSymbol`. 이름 그대로 기록함.
- 이 차는 LCI 전 G02라 서비스가 카탈로그에 없거나 값이 안 올 수 있음. 로그의 `DDS: not in the catalog` / `DDS: service …`, `avail` 줄로 구분.
- HUD 설정: PenguinDukeYDAuto/idrive7-EVAHUD(M440i로 보임)의 실측은 `configurationHUD.displayCheckbox` 143363(비트 0, 1, 12, 13, 17), 비트 0 = HUD 전체 켜기. 나머지 비트의 뜻은 모름 → `HUD.change`로 확인.

## 1.9.0 길안내 신호 (2027-01-01, 차에서 미확인)
- 근거: james10424/idrive7-custom `docs/HUD_SLOTS.md`. `de.bmw.infotainment.navigation.guiding.Guidance`(`Main_Instance`)에 `nextIntersection`(distance, unit, rawDistance), `conclusiveDart`(maneuver), `currentLaneGuiding`, `currentRoad`. 그 문서도 차가 실제로 채우는지는 확인하지 않았고, 안드로이드 오토 얘기는 없음.
- 판정: 로그에서 `AA.projectedGuidanceActive`가 true인 동안 `Nav.nextIntersection`·`Nav.conclusiveDart`가 바뀌고 같은 시각의 센터 화면(`scr` 줄)과 맞으면 신호로 길안내를 그림. 안 오면 센터 화면 읽기로 감.

## 1.10.0 신호등, 제한속도, 비, 공기압 (2027-01-02, 차에서 미확인)
- 신호등 0xD536 `RecognitionTrafficLightCamera`: 메시지 하나가 등 하나, 초당 약 14번(jaimeen77-cmyk/apps의 기록). 한국 G20에서 색 0 빨강, 2 초록, 3 노랑, 화살표 1 왼쪽, ID 63 = 없음. 색 번호는 차마다 다를 수 있음(mariusfpfa/BMW). x, y, z의 단위는 모름.
- 판정: HUD Redline에서 잘못 인식되던 곳(고속도로, 앞차 불빛)과 진짜 신호등에서 `TLight.light`의 z, y, q, status가 다른지 비교. 앞차는 같은 시각의 `Obj.*`에 있음.
- `TSR.TrafficSignRecognition`: 다른 앱들은 `presentWithdrawalLimitSpeed`가 1일 때 `presentClassLimitSpeed` × 5 km/h로 읽음.
- `Pos.rawPositionData`: `PICK`이 좌표를 버리고 수신 종류만 남김.

## 1.11.0 순정 길안내 목록 (2027-01-03)
- 2027-01-02 주행: 안드로이드 오토 안내를 시작하면 `GuidanceEventList.registeredViews`에 `IC.RB.Main`(계기판), 이어서 `HUD.RB.Main`이 생기고 `viewsChanged`가 안내 중에만 약 490번, 477번 옴. 내용은 Map이라 `{}`로 적혀 잃음(1.11.0에서 고침).
- 레드라인(jaimeen77-cmyk/apps) 기록: 안드로이드 오토는 다가오는 회전 하나의 종류, 거리, 도로(방향) 이름만 보냄. 다다음 회전, 차로, 제한속도, 단속카메라는 보내지 않음.
