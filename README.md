# ker_tools — KER Log

X4 (G02) MGU / iDrive 7에서 차 데이터를 모으는 도구를 **하나로** 합친 저장소입니다.
예전 도구 세 개(`Drive signal logger`, `Drive log → USB`, `SOME/IP catalog → USB`, 모두 aa_map_cluster)를 대신합니다.

| Store 항목 | 종류 | 하는 일 |
|---|---|---|
| **KER Log (drive log + USB)** `ker-log` 1.11.0 | 백그라운드 서비스 | 주행 신호 기록(듣기만 함), 진단 읽기(버튼을 눌렀을 때만), 센터 화면 JPEG(켰을 때만), USB 복사, 차량 정보 내보내기 |
| **KER Log** `ker_log` 1.6.0 | iDrive 앱 화면 | 상태 보기(ACC 설정 속도·거리 단계 실시간 표시) + 버튼 6개 |

## 설치 (MGU Store)
1. Store → Settings → **+ Add source** → `ker7123/ker_tools`, 브랜치 `main`
2. **KER Log (drive log + USB)** 설치 → **KER Log** 설치 (app-privacy 필요)
3. 예전 도구 삭제: `Drive signal logger`, `Drive log → USB`, `SOME/IP catalog -> USB`

## 쓰는 법
- 그냥 주행하면 됩니다. FAT32 USB가 꽂혀 있으면 **시동 1분 뒤와 10분마다** 자동으로 USB의 `ker-log/` 폴더에 복사됩니다.
- iDrive 앱 목록의 **KER Log**:
  - **USB로 복사** — 지금 바로 복사
  - **차량 정보까지 전체 내보내기** — 개발용 차량 정보(SOME/IP 카탈로그, HMI 파일 목록, 순정 ACC 그래픽, 카메라 점검, 서비스 로그)를 `ker-log/car-info/`에 (약 1분)
  - **센터 화면 캡처 켜기 / 끄기** — 1.4.1부터 **기본은 꺼짐**. 네이버 표지판 샘플처럼 화면이 필요할 때만 켭니다 (설정은 재부팅 후에도 유지)
  - **모듈 점검** (1.7.0) — P단, 시동 켠 채로 약 10~20분(추정). 모듈 목록, xDrive 상태와 앞축 토크, ACC를 알 만한 모듈(계기판·SAS·전방 레이더·KAFAS)과 xDrive 모듈이 답하는 항목(D000~DFFF)을 **읽기만** 함. P단을 벗어나거나 다시 누르면 멈추고, 다음에 이어서 함. 결과는 `ker-log/diag/diag-scan.json`
  - **ACC 값 추적** (1.7.0) — 모듈 점검 뒤에. 주행 중 **계기판 모듈의 값만** 읽어 바뀐 값을 주행 기록(`Diag.60.xxxx`)에 남김. 20분 뒤 저절로 꺼짐. 같은 진단 통로를 쓰므로 엠비언트 깜빡이가 조금 늦어질 수 있음
  - **USB의 옛 폴더 지우기** — 예전 도구가 만든 `ker-drive-log/`, `mgu-export/` 삭제 (두 번 눌러야 지워짐, 다른 파일은 건드리지 않음)
- 업로드할 때는 USB의 `ker-log/` 폴더 하나만 압축하면 됩니다.

## USB의 ker-log/ 폴더
```
ker-log/
  status.txt            버전, 연결된 신호 서비스, 신호 개수
  logs/drive-<UTC 시각>-01.jsonl  주행 기록 (시동/깨어남마다 새 파일, 8MB마다 -02, -03 …)
  center/scr-<UTC 시각>.jpg     센터 화면 (캡처를 켰을 때만, 주행 중 10초마다, 안드로이드 오토 길안내 중에는 4초마다, 바뀐 화면만)
  apps/ambient|cluster|aa-map/  엠비언트·계기판·AA 지도 앱 로그
  diag/diag-scan.json   모듈 점검 결과 (점검했을 때만)
  car-info/             (전체 내보내기 때만)
```
차 안에는 주행 로그 30MB, 화면 60MB까지 둡니다. USB에서는 화면은 차를 그대로 따라가고(차에서 지워지면 USB에서도 지워짐),
주행 로그는 차에서 지워져도 USB에 남겨 두고 **100MB**를 넘으면 오래된 것부터 지웁니다. 그래서 USB의 `ker-log/`는 **최대 약 160MB + 앱 로그**입니다.
1.4.0 기준 주행 로그는 1분에 약 0.2MB라서 차 안 30MB에 약 2시간, USB 100MB에 7시간 넘게 들어갑니다.

## 예전 도구와 달라진 점
- 체크섬·카운터 값만 바뀐 신호는 기록하지 않음 (예전 로그의 약 3/4이 이것이었음)
- 센터 화면: 압축 안 된 원본(장당 1~2MB, 최대 300MB) → JPEG(장당 약 100KB, 최대 30MB)
- 같은 로그를 USB에 두 번 복사하던 것 없앰
- 측후방(LCA) 이벤트 구독 수정: 이벤트를 속성이 아니라 broadcast로 요청 (예전엔 `Unknown event`로 실패)
- 속도 판단 수정: 예전엔 속도 대신 카운터 값을 읽어 정차 중에도 "주행 중"으로 봄
- 계기판 화면 캡처는 뺌 (이 차의 grabber로는 계기판 화면이 없음)

## 1.11.0 (2027-01-03): 순정 길안내 목록의 내용
- 순정 계기판·HUD가 받는 안내 목록(`GuidanceEventList.viewsChanged`)은 차에서 Map으로 오는데 1.10.0까지는 `{}`로만 적었음. 이제 회전 종류, 거리, 도로 이름이 `Nav.GuidanceEventList.viewsChanged`에 남음 (1초에 한 번까지, 듣기만 함)
- 좌표와 도로 연결 정보, 목적지의 이름은 기록하지 않음. 도로 이름은 남음
- 앱 화면(`ker_log` 1.6.0)은 그대로

## 1.10.0 (2027-01-02): 신호등, 제한속도, 비, 공기압
HUD에 쓸 수 있는지 보려고 새로 듣는 신호. 모두 듣기만 하고 **차에서 미확인**.
- 신호등 → `TLight.light`: 카메라가 보는 등마다 따로 한 줄. 색, 화살표, 위치(x, y, z), 상태, 품질. 바뀌면 바로, 위치만 바뀌면 0.5초마다. 앞차 불빛을 신호등으로 잘못 읽는 것을 무엇으로 걸러 낼지 정하려는 것
- 합쳐진 제한속도 → `TSR.*`, 비 센서와 와이퍼 → `Wiper.*`, 날씨 → `Weather.*`, 타이어 공기압과 온도 → `TPMS.*`
- 차의 위치는 **들어오는지만** 기록(`Pos.*`: 수신 종류, 위치가 있음/없음). 좌표는 쓰지 않음
- 앱 화면(`ker_log` 1.6.0)은 그대로

## 1.9.0 (2027-01-01): 길안내 신호 (HUD용)
네이버 지도가 안드로이드 오토로 안내할 때 차 안의 신호에 회전 방향·거리·차로가 오는지 확인하려는 것 (듣기만 함, **차에서 미확인**).
- `navigation.guiding.Guidance` → `Nav.*` (다음 회전 거리, 회전 종류, 차로 안내, 도로 이름. 0.5초에 한 번까지)
- 안드로이드 오토 안내 여부 → `AA.*`. 그 밖에 이름이 회전 안내처럼 보이는 내비·폰 연결 신호는 `Nav.<이름>.*`, 찾은 목록은 로그의 `guidance candidates:`
- 이름이 목적지·주소·위치·검색·연락처로 보이는 신호는 기록하지 않음. 단, 도로 이름은 기록되고 **센터 화면 캡처에는 지도와 도착 정보가 그대로 찍힘**
- 센터 화면 캡처를 켜 두면 안드로이드 오토 길안내 중에는 10초 대신 4초마다 저장. 화면 보관 한도 30MB → 60MB (장당 100KB면 안내 약 40분)
- HUD 시험판의 로그(`hud.log`)도 USB의 `apps/hud/`에 복사
- 앱 화면(`ker_log` 1.6.0)은 그대로

### 차에서 할 것 (한 번의 주행)
1. 출발 전 정차 중: FAT32 USB 꽂기 → KER Log 앱에서 **센터 화면 캡처 켜기** → 네이버 지도 안내 시작, 지도를 센터 화면에 띄워 두기
2. 회전이 여러 번 있고 과속카메라와 구간단속을 지나는 길로 20~40분. ACC와 핸들 보조도 평소처럼 사용
3. 도착 후 정차 중: **차량 정보까지 전체 내보내기** → USB의 `ker-log/` 폴더. 그 뒤 캡처는 꺼도 됨

## 1.8.0 (2026-12-31): HUD가 보여 주는 ACC, HUD 메뉴 설정값
12-15 주행에서 FASuS 그룹 2(아래 1.6.0)는 한 번도 오지 않았음. 이번에는 **계기판·HUD에 보여 줄 값을 모아 보내는 서비스**를 들음 (듣기만 함, 이 차에서 오는지는 미확인).
- `DisplayDataServer.functionalLibraryData` (있으면 `DisplayDataServer2`도): 바뀔 때마다 `ACC.hud` 한 줄
  `{state: on / standby / off, set 설정 속도, bars 거리 막대, sym, car, barsColor, limiter, wheel, hands}`. 원본은 속도가 들어 있어 계속 바뀌므로 5초에 한 번(크면 10초에 한 번)
- `KombiIF.statusHUDSelection` (iDrive의 HUD 표시 항목 설정): 바뀐 칸만 `HUD.change` 한 줄. 숫자는 켜진 비트·꺼진 비트도 같이 적음 → 메뉴에서 항목 하나를 끄면 어느 비트인지 바로 나옴. 차에 쓰지는 않음
- KER Log 앱 1.6.0: 신호 줄 맨 앞에 `ACC(HUD) 켜짐 설정 110 막대 3`, 그 뒤에 `HUD설정 N`(바뀐 횟수). 하나도 안 오면 `ACC 신호 없음 (HUD 값 0, 그룹2 0)`, 서비스가 없으면 `HUD 꺼짐`
- `analyze.py`: report.md에 **ACC on the HUD**, **HUD menu changes** 표

### 차에서 할 것
1. **정차 중**: iDrive HUD 메뉴에서 표시 항목을 **하나씩** 끄고 켜기 (3초쯤 간격, 순서 기억) → `HUD설정` 숫자가 오르는지
2. **주행 중**: 핸들 버튼으로 ACC 켜기 → 설정 속도 +/- 몇 번 → 거리 단계 한 바퀴 → 끄기 → 재개. 화면 확인은 동승자가 하거나 정차 후에
3. USB의 `ker-log/` 폴더

## 1.6.0 (2026-12-15): ACC 설정 속도·거리 단계 해독
차의 신호 설명(Cluster Redline probe)에서 FASuS `displayDriverAssistenceSystemLongitudinalGuidance`(서비스 0xb50e, 이벤트 0x8002, **이벤트 그룹 2**) 안에
`valueRequestSpeed`(설정 속도), `displayGapChoice`(거리 단계), `activeFunctionDriverAssistenceSystemLDM`(1 = ACC 작동)이 이름 그대로 들어 있는 것을 확인.
지금까지는 원본만 0.5초에 한 번 기록하고 아무도 읽지 않았음. 듣기만 하는 것은 그대로.
- 이 값은 **바뀔 때마다** 기록(카운터만 바뀐 것은 여전히 빼므로 양은 거의 그대로)하고, 받을 때마다 해독해서 바뀐 경우에만 `ACC.state` 한 줄
  `{on, fn, set, gap, setShown, gapMode, gapShown, isa, xcc, sld}` (4095·15 = 값 없음 → null). **단위는 아직 HUD와 맞춰 보지 않음** — 원본 숫자 그대로
- HUD의 "설정 속도 올리기/내리기" 제안: FASuS `displayForesight` → `ACC.suggest` `{offer: RAISE/REDUCE, speed, offset, isa, limit}`
- 이벤트 그룹별 FASuS 수신 횟수를 5분마다 로그(`FASuS groups`)와 앱으로. 주차 중 probe에서는 그룹 1만 오고 그룹 2는 0이었음 → 주행 중에도 0이면 이 차가 그룹 2를 앱에 안 보내는 것
- ECO PRO 보너스 후보: KombiIF `statusECORangeWon`, 타력 주행 거리 `statusDisplayMileageSailing` (5초에 한 번)
- KER Log 앱 1.4.0: 신호 줄 맨 앞에 `ACC 켜짐 설정 110 거리 3 · ▲제안`, 값이 한 번도 안 오면 `ACC 신호 없음 (그룹2 0)`
- `analyze.py`: report.md에 **ACC decoded** 표 (시각·속도·켜짐·설정·거리·제안)

### 다음 주행 때 할 것
1. ACC + 핸들 보조 켜기 → 센터 화면 KER Log에서 `ACC 켜짐 설정 …`이 뜨는지 (안전한 정차 때 확인)
2. 설정 속도 +/- 몇 번, 거리 버튼 한 바퀴 → HUD 숫자와 앱의 `설정`·`거리` 숫자가 같이 바뀌는지 (사진 한 장이면 단위 확정)
3. HUD 제안이 뜨면 `▲제안`/`▼제안`이 같이 뜨는지
4. 에코 프로 5분 이상 → 계기판 보너스 거리 사진 (`statusECORangeWon`과 비교)

## 1.5.0 (2026-12-14): ACC 서비스 찾기
지금까지 기록한 ACC 신호(ADV, FASuS 종방향, TSD 종방향)에서는 **설정 속도·거리 단계**가 보이지 않았습니다. HUD에는 나오니 다른 서비스로 오는 것으로 보고, 차의 신호 목록 전체에서 찾습니다(듣기만 함).
- 이름이 ACC·Cruise·Longitudinal·SpeedLimitAssist·HeadUp/HUD 등처럼 보이는 인터페이스는 **통째로** 기록 (이름당 1초에 한 줄, 값이 4KB를 넘으면 10초에 한 줄). 서비스가 뜨고 사라지는 것도 기록 (ACC를 켤 때만 뜰 수 있어서)
- 다른 인터페이스 안에서도 이름이 설정 속도·거리 단계·Cruise·ACC·핸들 버튼(MFL)처럼 보이는 값은 그 이름만 기록 (0.5초에 한 줄까지)
- 찾은 목록은 로그의 `acc candidates:` 줄. **전체 내보내기**에 `car-info/acc-catalog.txt` 추가: 찾은 인터페이스·이름 전체(알림 없는 값·메서드 포함, 메서드는 부르지 않음)와 지금까지 받은 횟수·마지막 값
- KER Log 앱(1.3.0) 신호 줄 맨 앞에 `ACC` 개수
- `analyze.py`: report.md에 **ACC search** 표 (값 종류가 2~30개인 신호 = 설정값 후보를 먼저), 그 신호의 변화는 Key moments에 `ACC`로 나옴

## 1.4.0 (2026-12-13): 로그 크기 약 1/17
1.3.0은 1분에 약 3.9MB를 써서 차 안 30MB가 8분 만에 찼고, 10분마다 USB로 복사하기 전에 지워진 부분은 사라졌습니다.
- 전방 카메라 물체 목록: 위치·종류·차선 비율(ObjectPosition, ObjectRecognition, ObjectSensorSpecificFrontCamera)만 2초에 한 번.
  오차(StandardDeviation)·확률(Probability)·움직임(ObjectMovement) 목록은 뺌. 빈 칸(물체 수보다 뒤)은 버리고 숫자는 소수 둘째 자리까지
- 매번 바뀌는 머리 필드(counter, timestamp, dataID, length)는 비교·기록에서 뺌
- 차선 경계 5초에 한 번, 전조등 조도 센서(LowBeam) 5초에 한 번, 토크 0.5초에 한 번
- 파일 번호를 -01, -02 …로 (예전엔 -10이 -2보다 앞에 정렬돼서 오래된 순서가 아닌 엉뚱한 파일이 지워짐)
- USB의 주행 로그는 차에서 지워져도 남김(최대 100MB)
- 센터 화면 JPEG 고침: 이 차에는 `nice` 프로그램이 없어서 1.3.0은 한 장도 저장하지 못했음 (`spawn nice ENOENT`)

## 개발
- 테스트(차 없이): `node test/ker-log.test.js`
- 앱 패키지: `python3 tools/pack_app.py app/ker_log` (src나 트리를 바꾼 뒤 꼭 다시 실행)
- 로그 읽기: `python3 tools/drive-log/analyze.py <USB의 ker-log 폴더>` → `analysis/report.md`, `timeline.csv`, `gallery.html`
- 신호 메모: [docs/LOG-NOTES.md](docs/LOG-NOTES.md)

## 라이선스
GPL-3.0-or-later. 앱(`app/ker_log`)은 carplay_map_toggle (Copyright (C) 2026 Isaak) 기반입니다. BMW 소프트웨어는 포함되어 있지 않습니다.
