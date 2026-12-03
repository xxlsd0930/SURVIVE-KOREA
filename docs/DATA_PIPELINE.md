# 실제 지리 데이터 전처리 파이프라인 (World Agent)

> 상태: **실제 원본으로 실행 완료 (2026-12-03).** 결과는 `data/processed/`, 실측치는 아래 8절.
> 원본 정리 내역(이름 변경·zip 묶음)은 `data/raw/SOURCES.md`.

## 1. 입력 (원본, 읽기 전용)

```
data/raw/osm/south-korea-latest.osm.pbf        OSM (원래 south-korea-261201.osm.pbf) — ODbL 1.0
data/raw/sgis/maps-main.zip                     행정경계 (StatGarten/maps, SGIS 2020) — 코드 MIT, 데이터 확인 필요
data/raw/natural-earth/ne_10m_coastline.geojson Natural Earth — Public Domain, WGS84
data/raw/natural-earth/ne_10m_land.geojson      Natural Earth — Public Domain, WGS84
```
파이프라인은 원본을 수정하지 않는다. 각 원본의 크기·SHA-256·형식·좌표계·범위·라이선스를 `data/processed/manifest.json`에 기록한다.

## 2. 실행

```bash
node build.mjs                                   # dist/tools/pipeline.js 등 빌드
node dist/tools/pipeline.js                      # data/raw → data/processed
node dist/tools/pipeline.js --minor-roads        # 주거지 도로(residential 등)까지 래스터화
node dist/tools/pipeline.js --buildings=full     # 건물 전체 꼭짓점으로 중심 계산(메모리↑). 기본 first(첫 노드)
node dist/tools/pipeline.js --fixtures var/fx    # 합성 원본 생성 후 처리 (개발·테스트용)
node dist/tools/viewerServer.js [--port 8090] [--processed DIR]   # 개발자용 Map Viewer
node dist/tools/realRoutes.js                    # 처리된 실제 도로망으로 도시 간 경로·예상 시간 측정
node dist/tools/realSmoke.js                     # SK_REAL_MAP=1 게임 서버 + 봇 2명 스모크
python3 tools/viewerShots.py [port]              # Map Viewer 스크린샷(var/preview/real_viewer_*.png)
node dist/tests/pipeline.test.js [--gen]         # 단위·통합 테스트 (합성 데이터)
SK_REAL_MAP=1 npm run serve                       # 게임 서버가 processed 기반으로 지도 생성 (기본은 꺼짐)
```

## 3. 단계

| 단계 | 내용 | 구현 |
|---|---|---|
| 원본 목록 | 파일 크기·SHA-256·종류 판별 | `pipeline/sources.ts` |
| Natural Earth | GeoJSON 읽기, 한반도 bbox(124.5~131.2°E, 32.8~38.9°N) 교차 지물만 보관 | `sources.ts` |
| SGIS | ZIP 중앙 디렉터리 직접 파싱 → GeoJSON/TopoJSON/Shapefile(.shp/.dbf/.prj/.cpg) 모두 읽음 | `zip.ts`, `vector.ts` |
| 좌표계 | `.prj`(WKT) 해석 → EPSG 코드 또는 TM 매개변수 직접 추출. 없으면 좌표 범위로 추정(manifest에 "추정"으로 표기) | `proj.ts` |
| OSM | PBF 3패스 스트리밍 디코더 (관계 → way → 필요한 노드만) | `pbf.ts`, `osm.ts` |
| 출생 지역 | 시군구 경계 → 특별시·광역시(구 병합)·특별자치시·시(일반구 병합)·군 | `sources.ts buildSpawnRegions` |
| 래스터화 | 위경도 → 게임 타일(등장방형 `lonToX/latToY`) 짝홀 스캔라인 채우기·두께 있는 선 | `vector.ts`, `build.ts` |
| 연결성 | `data/geo.json` 고속도로 경로의 도시 쌍마다 도로 BFS, 끊기면 직선 **generated** 연결 | `build.ts` |
| 출력 | 라이선스별 레이어 + 월드 청크 바이너리 + 뷰어용 경량 JSON | `build.ts` |

### 좌표계 지원
- EPSG:4326(WGS84), 4737(Korea 2000 경위도)
- 5179(UTM-K), 5181, 5185, 5186, 5187, 5188(Korea 2000 TM 계열, GRS80)
- 2097(구 측지계 Bessel, 7변수 Helmert로 WGS84 변환)
- 그 밖의 횡메르카토르는 `.prj` 매개변수로 직접 처리. GRS80과 WGS84의 차이(수 mm)는 무시한다.
- TopoJSON·GeoJSON에 좌표계 정보가 없으면 좌표 범위로 추정한다. 중부원점 계열(5181/5186/2097)은 범위만으로 구분할 수 없어 5186으로 가정하고 manifest에 "확인 필요"로 남긴다.

### OSM 추출 대상
- 도로: motorway, trunk, primary, secondary, tertiary(기본). unclassified·residential·living_street는 `--minor-roads` 옵션일 때만. bridge/tunnel 태그를 보존한다.
- 수계: waterway=river·canal(선), natural=water·waterway=riverbank·landuse=reservoir(면, 멀티폴리곤 조립 포함)
- 토지이용: forest/wood/scrub → 숲, farmland/meadow/orchard → 농경지, residential/commercial/retail/industrial → 도시 레이어, beach/sand → 모래, aeroway=aerodrome → 공항
- 해안선: natural=coastline way를 끝점으로 이어 닫힌 링(섬)만 사용한다. 본토 해안선은 추출 경계에서 끊기므로 NE land와 SGIS를 쓴다.
- 시설(POI): 병원, 경찰서, 소방서, 주유소, 학교, 시장, 약국, 편의점, 마트, 공항, 항구, 여객터미널
- 지명(place=city/town/village), 봉우리(natural=peak + ele)
- 건물: 기본은 첫 노드 좌표 + 종류만 축약 저장(SKBD 바이너리). 190m/타일 축척에서는 건물 외곽이 의미가 없어서다.
- **제외:** landuse=military, military=*. 지시서 5절(민감 시설 가상화)에 따라 개수만 기록하고 위치는 저장하지 않는다. 게임의 군사시설은 `data/geo.json`의 가상 시설만 사용한다.

## 4. 출력 (`data/processed/`)

```
manifest.json                출처·라이선스·좌표계·범위·해시·경고·출력별 라이선스
regions.json                 출생 지역 후보(실제 경계 기반) + 게임 data/regions.json 과의 이름 매칭
layers/osm/                  ODbL — roads.json.gz, waterways.json.gz, areas.json.gz, coast_rings.json.gz,
                             pois.json, places.json, peaks.json, buildings.skbd.gz(+buildings_kinds.json)
layers/ne/                   Public Domain — ne_land_korea.geojson.gz, ne_coastline_korea.geojson.gz
layers/sgis/                 라이선스 확인 필요 — boundaries.geojson.gz, datasets.json(발견한 데이터셋·LICENSE 원문 일부)
world/chunks.bin.gz          게임 월드 기반 (아래 형식)
world/meta.json              크기·투영·레이어 의미·출처별 타일 수·연결성·왜곡 검사 결과
viewer/*.json                Map Viewer용 단순화 데이터 (브라우저는 원본이 아니라 이것만 읽는다)
```

### world/chunks.bin 형식 (SKWC v1)
- 헤더 16바이트: `"SKWC"`, u32 버전(1), u32 CHUNKS_X(60), u32 CHUNKS_Y(104)
- 이어서 청크(행 우선, 32×32)마다 5개 레이어 × 1024바이트:
  1. `tiles`: `shared/tiles.ts`의 T 값
  2. `provenance`: 비트 1=OSM, 2=NE, 4=SGIS, 8=**generated**
  3. `urban`: 1=주거, 2=상업, 3=공업, 4=공항
  4. `roadcls`: 1=motorway … 6=minor, 7=generated 연결
  5. `elev`: 10m 단위 추정 표고 (generated)

### 실제 데이터 / 게임 생성물 구분 (provenance)
아래는 모두 **generated 비트**로 표시하며, 실제 데이터처럼 보여주지 않는다.

| generated 항목 | 이유 |
|---|---|
| 표고·산지·암벽 | 실제 DEM이 없다. OSM 봉우리 표고를 원뿔 보간한 **추정치**다. |
| 대한민국 밖 육지(북한·대마도 등) | 통행 불가 암벽으로 처리한 게임 규칙이다. |
| 도로 연결 보정선 | 래스터화 뒤 끊긴 주요 도시 쌍을 잇는 직선이다. |
| 게임 생성기 결과 | 도시 격자 도로, 건물, 통제센터, 가상 군사시설 등. `MapGen.provenance`에서 실제 기반 타일과 달라진 곳은 모두 generated다. |

## 5. 압축·축척과 상대 위치

- 투영은 기존 게임과 같은 등장방형 선형 투영이다(1920×3328 타일, 약 0.19km/타일). 도시 간 상대 위치는 실제 거리 비율을 유지한다.
- 경도 방향 축척은 위도에 따라 약 ±3~4% 달라진다. 검사 결과는 `meta.distortion`에 기록된다(합성 실행: 0.995~1.037).
- "20~30분 플레이에 맞춘 압축"은 축척(타일당 거리)과 이동 속도로 조정한다. 실제 형태를 국소적으로 왜곡하지 않는다.
- 도시 중심부(게임 지역 반경 0.8배 안)에서는 게임 생성기가 실제 도로를 지우고 게임용 격자 도로로 대체한다. 이 축척에서 실제 도로를 그대로 그리면 건물 블록이 사라지기 때문이며, 대체된 타일은 generated로 표시된다.

## 6. 게임 서버 연동

- `server/world/realBase.ts`는 `SK_REAL_MAP=1`이고 `data/processed/world/chunks.bin.gz`가 있을 때만 실제 기반을 읽는다. 다른 경로를 쓰려면 `SK_PROCESSED_DIR`을 지정한다.
- `generateMap(seed, onProgress, { real })`의 동작:
  - `real`이 있으면 육지·바다·수계·도로·토지이용을 실제 기반에서 가져오고, 도시·건물·출생점은 기존 생성 규칙으로 만든다.
  - 표고 데이터가 없으면 산지만 노이즈로 보충한다.
  - 결과에 `MapGen.source = 'real' | 'procedural'`과 `MapGen.provenance`가 붙는다.
- 기본값(플래그 없음)은 기존 절차 생성이며 Phase 1 동작과 같다.

## 7. 한계 (확인된 것)

- OSM PBF: zlib Blob만 지원한다(lzma·lz4·zstd 미지원, Geofabrik 기본은 zlib). 노드 위치 메타(denseinfo)는 무시한다.
- ZIP: ZIP64와 암호화를 지원하지 않는다. 4GB를 넘거나 항목이 65535개를 넘으면 실패한다.
- 멀티폴리곤: 끝점 공유 기반 단순 조립이다. 자기 교차나 중첩 내부 링은 검증하지 않는다.
- SGIS 코드 체계: 통계청 2013 코드와 2018 이후 행정표준코드(강원·전북 특별자치도 포함)를 지원한다. 그 밖의 속성명은 `code/SIG_CD/ADM_SECT_C`, `name/SIG_KOR_NM/SGG_NM` 순으로 찾는다.
- 메모리: 실제 실행 최대 RSS 약 3.5GB (`--max-old-space-size=6000` 권장). 8GB 미만 PC에서는 부족할 수 있다.

## 8. 실제 원본 확인·실행 결과 (2026-12-03)

### 8.1 원본 구조·좌표계·범위·라이선스

| 원본 | 구조 | 좌표계 (판별 근거) | 범위 / 규모 | 라이선스 |
|---|---|---|---|---|
| OSM `south-korea-latest.osm.pbf` (293.3MB) | PBF, zlib Blob | WGS84, 1e-7도 정수 (PBF 규격) | 헤더 bbox 124.32~132.34°E, 32.36~38.65°N | ODbL 1.0 |
| NE `ne_10m_land.geojson` (10.2MB, 원래 .txt) | GeoJSON FeatureCollection, 지물 11 | CRS84 (`crs` 속성) | 전 세계 → 한반도 bbox 교차 폴리곤 7개 보관 | Public Domain |
| NE `ne_10m_coastline.geojson` (10.1MB, 원래 .txt) | GeoJSON, LineString 4,133 | CRS84 | 전 세계 → 한반도 bbox 교차분만 보관 | Public Domain |
| SGIS `maps-main.zip` (8.8MB) | GeoJSON 18개: `전국_시도_경계.json`(17) + 시도별 `*_시군구_경계.json` 17개(합 250). 속성은 `id`(코드)·`title`(이름) 2개뿐, `crs` 없음, `.prj` 없음 | **EPSG:5179 (UTM-K)** — 좌표 범위 추정(X 746,111~1,387,831 / Y 1,458,603~2,068,444). 검증: 역투영 후 서울 면적 605km², 부산 783km², 서울 중심 126.99°E 37.55°N 으로 실제와 일치 | 2020년 경계. 시도 2자리·시군구 5자리 **통계청(2013 체계) 코드** (11 서울, 21 부산 … 39 제주). 강원특별자치도·전북특별자치도 명칭 변경(2023) 이전, 군위군은 경북 소속 | 코드 MIT (© 2022 StatGarten), 데이터는 SGIS 이용약관 **확인 필요** |

파이프라인 수정 사항 (실제 구조 대응):
- SGIS 시도별 파일 17개를 같은 좌표계끼리 하나의 시군구 데이터셋으로 병합 (`build.ts`).
- 속성명 `id`/`title` 지원 (`sources.ts`).
- 건물 130만 개 대응: 'first' 모드에서 way 레코드 객체 대신 typed array에만 저장 (`osm.ts`).
- 축척상 고가도로·지하차도 태그가 도심 전체를 교량·터널로 만드는 문제 → 교량은 물 위일 때만, 터널은 도시 토지이용 밖에서만 적용 (`build.ts`). 원래 태그는 `layers/osm/roads.json.gz`에 보존.
- 봉우리 원뿔 표고 추정이 완벽한 원으로 보이는 문제 → 노이즈로 반경을 흔듦 (generated 표시는 동일).
- 실제 기반 게임 월드: 도시 중심부의 폭 3타일 미만 실개천은 블록을 끊으므로 제거(`gen.ts`, generated로 표시).

### 8.2 실행 성능 (컨테이너: 메모리 8GB, CPU 2)
- 전체 파이프라인 약 115초, **최대 RSS 3.48GB**, CPU user 약 117초.
- OSM 추출 31초(3패스). way 참조 노드 1,443만 → 필요 노드 1,327만.

### 8.3 추출 결과 (OSM)
| 항목 | 수 |
|---|---|
| 도로 way (tertiary 이상) | 274,784 (residential 등 493,116개는 기본 옵션에서 제외) |
| 하천 선 (river/canal) | 3,106 |
| 면 (수계·토지이용) | way 222,643 + 멀티폴리곤 7,796 (열린 링 4) |
| 건물 (첫 노드 축약) | 1,389,238 |
| 시설 POI | 65,717 (노드 46,369 + way 19,348) |
| 지명 / 봉우리 | 16,615 / 16,283 |
| 해안선 | way 5,643 → 닫힌 섬 링 4,063, 열린 체인 24 |
| 군사시설 (추출 제외, 개수만) | 4,690 |

### 8.4 출생 지역 (`data/processed/regions.json`)
- 162개: 특별시 1, 광역시 6, 특별자치시 1(세종), 시 77, 군 77.
- 광역시 소속 군(부산 기장, 대구 달성, 인천 강화·옹진, 울산 울주)은 광역시에 포함, 일반시의 구(수원·성남·고양·용인 등)는 상위 시로 병합.
- 제주시·서귀포시는 행정시로 '시'에 포함.
- 게임 월드 범위(경도 125.9~129.9) 밖: 울릉군 1곳 (`inWorld: false`).
- 게임 `data/regions.json` 22개 중 22개 이름 매칭 (경기 광주시 ↔ 광주광역시 오매칭 방지 규칙 포함).

### 8.5 월드 타일 출처 분포 (1920×3328 = 6,389,760 타일, 비트 중복 가능)
OSM 2,549,764 · NE 6,306,416 · SGIS 2,829,853 · generated 1,242,014 · 대한민국 밖 육지(통행 불가) 483,126.
연결성 검사 31쌍 모두 실제 도로로 연결 → generated 연결 도로 0건. 거리 왜곡비 0.995~1.037.

### 8.6 도시 간 실제 도로 경로 (`node dist/tools/realRoutes.js`, `world/routes.json`)
게임 도시 격자 적용 전, 래스터화된 실제 OSM 도로만으로 8방향 최단 경로.

| 구간 | 연결 | 경로(타일) | 게임 거리(km) | 7.5타일/초 | 도로 종류 반영 | 지시서 목표 |
|---|---|---|---|---|---|---|
| 남양주→서울 | ○ | 130 | 25 | 0.3분 | 0.3분 | 1~2분 |
| 대전→서울 | ○ | 821 | 156 | 1.8분 | 1.9분 | 2~3분 |
| 대구→서울 | ○ | 1,412 | 268 | 3.1분 | 3.2분 | 3~4분 |
| 부산→서울 | ○ | 1,927 | 366 | 4.3분 | 4.4분 | 4~6분 |
| 광주→서울 | ○ | 1,567 | 298 | 3.5분 | 3.5분 | - |
| 강릉→서울 | ○ | 1,039 | 197 | 2.3분 | 2.5분 | - |
| 목포→서울 | ○ | 1,805 | 343 | 4.0분 | 4.1분 | - |
| 제주→서울 | × (섬) | - | - | - | - | 해상 이동 필요 |

### 8.7 게임 서버 연동 확인 (`node dist/tools/realSmoke.js`, 8/8 통과)
- SK_REAL_MAP=1 서버에서 방 생성→로비 3.2초, 생성기 결과 `source=real`, 건물 343개(절차 생성 약 625개보다 적음 — 도시 외곽은 실제 도로·숲을 유지하고 격자는 중심부 0.8반경에만 적용되기 때문).
- 봇 2명 부산 출생, 6초 이동(11.3타일, ack 119/119), 상대 위치 수신 오차 0.34타일, 서버 RSS 247MB.
- 기존 절차 생성 경로: `npm test` 79/79, 파이프라인 테스트 31/31 통과.

### 8.8 산출물 크기 (`data/processed`, 합계 약 137MB)
| 경로 | 크기 | 비고 |
|---|---|---|
| layers/osm/ | 98MB | areas.json.gz 58MB, roads.json.gz 21MB, pois.json 8MB, buildings.skbd.gz 7.6MB |
| viewer/ | 30MB | roads.json 22MB (Map Viewer용) |
| layers/sgis/ | 6.4MB | |
| world/ | 2.9MB | chunks.bin.gz — **게임 서버에 필요한 것은 이것과 meta.json뿐** |
| layers/ne/ | 0.8MB | |

### 8.9 Map Viewer 스크린샷
`var/preview/real_viewer_korea.png`, `real_viewer_seoul.png`, `real_viewer_busan.png`, `real_viewer_metro_provenance.png`(출처별 색), `real_viewer_metro_urban_pois.png`(도시 토지이용·POI), `real_viewer_jeju.png`.

## 9. Phase 2 변경 (World Agent, 2026-12-03)

### 기본 지도 모드 전환
- **기본값이 실제 지리 데이터 기반 지도**로 바뀌었다(`data/processed/world` 가 있으면 사용). `SK_REAL_MAP=0` 으로 절차 생성 지도를 쓸 수 있고, 처리 결과가 없으면 자동으로 절차 생성으로 폴백한다.
- 근거(시드 12345 실측): 전체 테스트 `dist/tests/run.js` 112/112 통과(실제·절차 두 모드 모두), 22개 출생 지역 모두 식량·의료·장비·차량 "충분"(`tools/regionSupply.ts`), 4개 기준 구간 승용차 실주행 시간 모두 목표 범위, 생성 4.2~4.7초(워커).

### 실제 지도에서 바뀐 생성 규칙 (모두 provenance generated)
- 고속도로(OSM motorway)는 도시 중심부를 관통해 유지(서울 도심만 예외) — 대전·천안·수원을 지나는 간선이 끊기지 않게.
- 도시 내부 건물 보강(실제 모드 건물 335 → 470), 시설별 실내 가구와 가구 위 컨테이너(1,374개, 전부 문에서 도보 도달 가능).

### 서울 차량 진입 설계 (두 모드 공통)
- **외곽 차단선:** 통제센터 울타리 전체를 감싸는 원(반경 약 113타일)에 버려진 차량(`WRECK`, 다리 위는 `RUBBLE`)을 쌓고, 검문 통로 3곳(남남동 85°, 서 200°, 북북서 285°)만 남김. 도보는 WRECK 위를 느리게 지나갈 수 있어 어디로든 진입 가능.
- **도심 잔해:** 차단선 안의 도로·주차장(콘크리트)에 잔해 덩어리를 촘촘히 배치(도심일수록 확률 높음). 각 외곽 방향 진입로에서 통제센터 네 게이트까지 차량 회랑(폭 7타일, 일부러 구불구불)은 비워 둔다. 인접 도시(남양주·성남 등) 중심부(0.6r)에는 서울 잔해를 놓지 않는다.
- 서울 도심(0.55r) 안에는 운전 가능한 차량을 스폰하지 않는다.

### 지역 간 실제 주행 시간 (`node dist/tools/travelTime.js [seed] [차량]`)
`shared/vehicle.ts` 의 `stepVehicle`(가속·감속·조향·지형 배율, `data/balance.json` speedScale 0.55)로 실제 도로 경로를 따라 주행 시뮬레이션. 목적지는 통제센터 네 게이트 중 실제 경로가 가장 짧은 곳.

| 구간 (승용차) | 실제 지도 | 절차 생성 지도 | 목표 |
|---|---|---|---|
| 남양주 → 서울 통제센터 | 1.32분 | 1.17분 | 1~2분 |
| 대전 → 서울 통제센터 | 2.93분 | 2.47분 | 2~3분 |
| 대구 → 서울 통제센터 | 3.90분 | 3.65분 | 3~4분 |
| 부산 → 서울 통제센터 | 5.13분 | 4.87분 | 4~6분 |

SUV(실제 지도)는 남양주 1.43 / 대전 3.15 / 대구 4.17 / 부산 5.57분 — 최고속도가 낮아 대전·대구가 약간 초과. 측정 운전자는 단순 경로 추종 봇이라 사람보다 코너에서 보수적일 수 있다.

### 제주 탈출
제주권 선박 6척, 보트 타일만으로 본토 항구 도달: 실제 지도 여수·부산·인천·포항, 절차 지도 목포·여수·부산·울산·인천·포항.
