# data/raw — 원본 지리 데이터 (수정 금지)

사용자가 제공한 원본(사용자 PC `Survive Korea` 폴더)을 내용 변경 없이 복사해 아래 이름으로 정리했다.
파일 내용은 바이트 단위로 원본과 같다. 단, 이름과 묶음 방식이 다른 경우가 있다.

| 정리된 경로 | 원본 이름 | 변경 내용 | SHA-256 |
|---|---|---|---|
| osm/south-korea-latest.osm.pbf | south-korea-261201.osm.pbf | 이름만 변경 (Geofabrik 2026-12-01 추출본으로 추정) | 아래 표 |
| natural-earth/ne_10m_coastline.geojson | ne_10m_coastline.txt | 확장자만 변경 (내용은 GeoJSON, CRS84) | 아래 표 |
| natural-earth/ne_10m_land.geojson | ne_10m_land.txt | 확장자만 변경 (내용은 GeoJSON, CRS84) | 아래 표 |
| sgis/maps-main.zip | maps-main/ (압축 해제된 폴더) | 폴더를 zip으로 묶음. 포함: LICENSE, README.md, download.ts, package.json, .env.template, json/*.json(시도 1 + 시군구 17). **svg/, web/, images/ 는 미포함** (게임 데이터에 불필요) | 아래 표 |

## 라이선스 (원본 기준)
- OpenStreetMap: ODbL 1.0 — "© OpenStreetMap contributors"
- Natural Earth: Public Domain
- maps-main: 저장소 코드 MIT (© 2022 StatGarten). 경계 데이터는 통계청 SGIS 오픈 API에서 수집한 2020년 행정구역 경계 — **SGIS 데이터 이용 조건은 별도 확인 필요**

## SHA-256 (전체)
```
6f75ae0e0de157b14946e2255eb1f5486d9a13819032e26d4610852d296788f6  natural-earth/ne_10m_coastline.geojson
1ac90796408bc6ad6911d69448485d3c4dbf2190370080368a09976e1c9f7416  natural-earth/ne_10m_land.geojson
8639ccdfd65cc5068370fff167e123d36d85bab827a96fbfb2641ce3c0cae067  osm/south-korea-latest.osm.pbf
8dc3794948f9957f774d0a1375d693e6974022a4893d940184a740a55c2dde2d  sgis/maps-main.zip
```

## 이 PC에서 원본 배치하기
용량 문제로 원본 사본(약 320MB)은 이 폴더에 다시 복사하지 않았다. 파이프라인을 이 PC에서 돌리려면 바탕화면 `Survive Korea` 폴더의 원본을 아래 이름으로 옮긴다(내용은 바꾸지 않는다).

- `south-korea-261201.osm.pbf` → `data/raw/osm/south-korea-latest.osm.pbf`
- `ne_10m_coastline.txt` → `data/raw/natural-earth/ne_10m_coastline.geojson`
- `ne_10m_land.txt` → `data/raw/natural-earth/ne_10m_land.geojson`
- `maps-main` 폴더 → zip으로 압축해 `data/raw/sgis/maps-main.zip` (zip 최상위에 `maps-main/` 폴더가 오도록)

그다음 `npm run build` 와 `node --max-old-space-size=6000 dist/tools/pipeline.js` 를 실행한다.
`data/processed/layers`, `data/processed/viewer` 도 이때 다시 만들어진다.
