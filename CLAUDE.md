# CLAUDE.md

대한민국에서 살아남기 (SURVIVE KOREA) — 2.5D 아이소메트릭 실시간 멀티플레이 재난 생존 게임.

**작업 시작 전에 `TASKS.md`를 먼저 읽는다.** 완료 내역, 남은 작업, 다음에 이어서 할 내용이 정리되어 있다.

## 스택
- 클라이언트: React 19 + TypeScript + Canvas 2D (`client/src/`)
- 서버: Node 22.5+ (`node:sqlite`), WebSocket(`ws`), 20Hz 틱 / 10Hz 스냅샷 (`server/`)
- 공용 프로토콜·물리: `shared/`
- 데이터: `data/*.json` (직업·아이템·밸런스·재난·NPC·worldgen), 실제 지도 `data/processed/world`
- 빌드: esbuild (`build.mjs`) → `dist/`

## 명령
- `npm run build` / `npm test` (빌드 포함) / `npm start` (http://localhost:8080)
- `npm run typecheck`
- 브라우저 E2E: `python tests/e2e2.py`, `python tests/e2e_p2.py`
- 도구: `node dist/tools/facilityCheck.js`, `node dist/tools/travelTime.js [seed] [차량]`
- Windows: `START_GAME.bat`, `STOP_GAME.bat`, `RUN_TESTS.bat`

## 규칙
- 소규모(2~4명) 기준 개발. 20인·장시간 부하 테스트는 배포 전 단계로 미룬다.
- 매 변경마다 build + `npm test` + 변경 기능 짧은 확인.
- 서버 권한 검증(거리·벽·uid)과 테스트 판정 조건은 완화하지 않는다.
- 실행하지 않은 테스트는 "미실행"으로 기록한다.
- 작업이 끝나면 `TASKS.md`와 `docs/DEVLOG.md`를 갱신한다.

## 문서
`docs/ARCHITECTURE.md`(설계·에이전트 계약), `docs/DEVLOG.md`, `docs/TEST_REPORT.md`, `docs/PHASE2_5_REPORT.md`, `docs/PERFORMANCE.md`, `docs/PHASE2_BALANCE.md`, `docs/DATA_PIPELINE.md`
