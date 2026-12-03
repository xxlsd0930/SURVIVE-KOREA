# 개발 진행 기록

## 2026-12-03 — Phase 0: 개발 환경 분석 및 설계 (Main Agent)

### 진행
- 최초 지시서(탑다운)로 착수 → 같은 날 **수정 지시서**(2.5D 쿼터뷰, 직업·악명·최종 보스, 30분 세션) 수신 후 방향 전환.
- 지시서 32절에 따라 이번 작업 범위를 **Phase 0 + Phase 1** 로 한정.
- 사용자 요청으로 에이전트 분업 체계 도입: Main / World / Server / Design / QA (Game·Disaster는 Phase 2·3부터).

### 결정 사항
| 결정 | 이유 |
|---|---|
| Phaser·Vite 대신 Canvas 2D 자체 엔진 + esbuild | 작업 환경에서 패키지 설치(네트워크) 차단. Phaser 미보유 |
| 지도는 손수 입력한 위경도 근사 + 절차 생성 | 공개 지리 데이터 다운로드 불가. README에 명시 |
| 월드 1920x3328 타일 (기준 960x1664의 2배) | 차량 이동 시간 목표(부산→서울 4~6분)와 건물 내부 크기 확보 |
| 지도 생성은 worker_threads | 생성 약 8초 — 메인 루프 정지 방지 |
| 저장소 node:sqlite | Node 22 내장, 추가 설치 불필요 (실험 기능 경고 있음) |
| 이후 Phase용 데이터(items/vehicles/npcs/disasters/loot.json) 선작성 | 최초 지시서 작업 중 작성됨. **Phase 1 코드와 미연결** |

### 작성 파일 (Main)
- `shared/` constants, tiles, physics, protocol
- `data/` regions, geo, items, loot, vehicles, npcs, disasters (.json)
- `server/data.ts`, `server/util.ts`, `server/world/gen.ts`(초안, 이후 World Agent 담당)
- `docs/ARCHITECTURE.md`, `package.json`, `tsconfig.json`, `build.mjs`

## 2026-12-03 — Phase 1: 실제 멀티플레이 핵심 프로토타입 (완료)

### 에이전트별 작업
| 에이전트 | 결과 |
|---|---|
| World | World API(청크·개요 지도·지명·출생점), worker_threads 생성(약 4~6초), 지도 검사 25종, mapPreview 도구 |
| Server | HTTP/WS 서버, 방·로비·빠른 매칭·방 코드·연습 모드·카운트다운·30분 세션, 서버 권한 이동, 재접속, SQLite 프로필, 봇 라이브러리 |
| Design | 메인 화면·로비·출생 선택·2.5D 아이소 엔진·HUD·예측/보간·전국 지도 |
| QA | `npm test`(79/79), 브라우저 2개 E2E(17/17), 20봇 부하, TEST_REPORT.md. 문이 막힌 건물 버그(B1) 발견·수정 |
| Main | 프로토콜·데이터·빌드 설정, 데이터 경로 탐색 수정, 서울 반경 축소(58→48), 워커 경로 탐색 수정(B6), 통합 테스트 재실행, README |

### 완료 기준 확인
"서로 다른 브라우저 두 개가 같은 서버에 접속하여 같은 월드를 이동" → 실제 Chromium 2개 E2E로 확인 (위치 오차 0.00~0.47타일, 재접속 후 위치 유지).

### 미해결
- 이동 시간 목표 미달 구간(남양주·대전 → 서울) — Phase 2 차량 속도와 함께 조정
- 실제 사용자 20명 접속·GPU FPS 미측정

## 2026-12-03 — 실제 지리 데이터 파이프라인 (도구 준비, 실제 데이터 미실행)
- 사용자가 OSM PBF, SGIS 경계 zip, Natural Earth 해안선·육지를 제공 (사용자 PC `Survive Korea` 폴더).
- 폴더 연결이 아직 안 돼 원본은 미수령. World Agent가 PBF 디코더, ZIP·좌표계 변환, 라이선스별 레이어 분리, Map Viewer, `SK_REAL_MAP` 연동 경로를 합성 데이터로 구현·검증(31/31).
- 문서: `docs/DATA_PIPELINE.md`, `NOTICE`(초안, SGIS 라이선스는 원본 확인 후 확정).

## 2026-12-03 — 실제 지리 데이터 파이프라인 실행
- 사용자 PC 폴더 연결 후 원본 사본을 `data/raw/{osm,sgis,natural-earth}`로 정리(이름·확장자 변경 내역과 해시는 `data/raw/SOURCES.md`).
- World Agent가 실제 데이터로 실행: 115초, 최대 RSS 3.48GB. 도로 27.5만, 건물 139만(축약), POI 6.6만, 출생 지역 162곳(시·군), 연결성 31쌍 모두 실제 도로로 연결(보정 0건).
- SGIS 경계: crs 정보가 없어 좌표 범위로 EPSG:5179 판별, 2020년 경계·2013 코드 체계. 데이터 이용 조건은 사람 확인 필요.
- Main: gameStart에 `mapSource`/`attribution` 추가, 출생 선택·전국 지도에 출처 표기(OSM ODbL 표기 포함).
- 실제 모드(`SK_REAL_MAP=1`)로 실제 브라우저 2개 E2E 17/17 통과. 기본값은 절차 생성 유지.

## 2026-12-03 — Phase 2: 생존·파밍·성장·차량 (완료, 일부 검증 미실행)

### 진행
- 기준선: 착수 전 `npm test` 79/79, 브라우저 E2E 17/17.
- Main이 공통 계약 정의: 프로토콜(SelfState·ItemStack uid·BoxRef·Action/actResult·fx·death), 가구·WRECK 타일, `shared/movement.ts footSpeed`, GameSim 인터페이스, 파일 소유권(ARCHITECTURE.md P2-1~P2-7).
- 사용자 일시 정지로 World·Server·Design 에이전트가 중단돼 재시작(이전 작업물 이어받음).
- 사용자 요청으로 QA를 조기 마무리 — Phase 2 행동 포함 20인 부하는 미실행.

### 에이전트별 작업
| 에이전트 | 결과 |
|---|---|
| Game | `server/game/` 13개 모듈, `shared/vehicle.ts`, `professions.json`, `balance.json`, items.json 설명·문구, 단위 테스트 25/25, `PHASE2_BALANCE.md` |
| World | 시설별 가구·가구 위 컨테이너(접근성 전수 검사), 실제 지도 건물 보강(335→470), 서울 외곽 차단선·차량 회랑, 실제 고속도로 도시 관통, 제주 탈출 검증, 이동 시간 도구, **기본 지도를 실제 데이터로 전환** |
| Server | GameSim 통합, Action 검증·속도 제한·rid 중복 방지, 난입 5분 제한·재접속 상태 복원, 컨테이너 표시 반경 24로 스냅샷 30% 축소, 스모크 55/55, B3 수정 |
| Design | 직업 선택·사망 화면, 생존 HUD, 인벤토리·컨테이너·제작·차량 UI, 가구·차량·직업 의상 그래픽, 효과음, 웨이포인트, 횡단보도·라벨 겹침·개요 지도 색 수정 |
| QA | 브라우저 Phase 2 시나리오 38/40, Phase 1 회귀 17/17, TEST_REPORT(Main이 조기 마무리 정리) |
| Main | 계약·통합, 파손 차량 탑승 거부, F 키 차량 우선순위, README·DEVLOG·TEST_REPORT 정리 |

### 남은 문제
- P2-Q1 부산 파밍(브라우저 시나리오 실패), Phase 2 부하 테스트 미실행, SUV 이동 시간 상한 소폭 초과.

## 2026-12-03 — Phase 2.5: 버그 수정·밸런스·성능 (완료, 부하·전체 시나리오 테스트는 미실행)
- Phase 2를 커밋 `759a1ce`(브랜치 `phase2-baseline`)에 백업하고, 기준선(npm test 168/168, 시설·주행·렌더 수치)을 먼저 측정했다.
- **부산 파밍:**
  - 필수 시설은 지역마다 보충한다.
  - 컨테이너는 서버 기준으로 도보 접근을 검증하고, 끊긴 건물에는 출입문을 보충하고 갇힌 상자는 옮긴다.
  - 특산품 보장 컨테이너를 둔다. 주유기·문 위치 버그를 고쳤다.
- **서울:**
  - 잔해를 1만 6천 타일에서 차량 437대(오브젝트 단위)로 줄였다.
  - 외곽 차단선과 검문 통로 3곳을 두고, 설정은 `data/worldgen.json`으로 뺐다. 차량 겹침 스폰을 제거했다.
  - 시드 20261203의 서울행 주행 실패를 해결했다.
- **렌더링:** 청크 정적 캐시, 레코드 재사용, 지면 프리렌더 시간 예산, 밤 레이어 캐시, React 선택자 구독. 서울 줌1(CPU 4배 감속) 6.6 → 69.9 FPS.
- **조작:** 예측 위치 틱 보간, 줌 보간, 운전 시선 앞당김, 속도 맞춤 애니메이션, 상호작용 대상의 시야 판정과 Q 순환.
- **운영:** F3 실측 모니터, 서버 틱 분포·CPU·바이트 측정, 실행 스크립트(.bat), 기본 HOST 127.0.0.1, `SK_SEED`.
- 사용자 지침으로 20인·장시간·전체 시나리오 테스트는 배포 전으로 미뤘다. 상세: `docs/PHASE2_5_REPORT.md`, `docs/PERFORMANCE.md`.
