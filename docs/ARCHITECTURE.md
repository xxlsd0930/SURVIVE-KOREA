# SURVIVE KOREA — 아키텍처 (Phase 0 설계 문서)

> 기준 문서: 수정 개발 지시서(2.5D 쿼터뷰, 20인, 30분 세션). 이 문서는 에이전트 간 **계약(인터페이스)** 이다.
> 계약을 바꾸려면 Main Agent가 이 문서와 `shared/*`를 먼저 수정한다.

## 1. 개발 환경 분석 결과

| 항목 | 상태 | 결정 |
|---|---|---|
| 기존 프로젝트 | 없음 | 신규 생성 |
| Node.js | v22 (node:sqlite 내장, 실험 기능) | 서버 런타임 + SQLite 저장소 |
| TypeScript / esbuild / ws / React 19 | 오프라인 사용 가능 | 그대로 사용 |
| Phaser / Vite | **설치 불가** (패키지 네트워크 차단) | Canvas 2D 자체 아이소메트릭 엔진 + esbuild 번들러로 대체 |
| 실제 지도 데이터 | 외부 다운로드 불가 | `data/geo.json` 수기 근사 좌표로 절차 생성 (README에 명시) |
| Playwright + Chromium | 사용 가능 | 브라우저 2개 실접속 E2E 테스트 |

## 2. 폴더 구조와 담당 에이전트

```
survive-korea/
├─ shared/            공용 타입·상수·타일·충돌      (Main Agent)
├─ data/              JSON 설정 데이터                 (Main Agent; 지역=World, 재난=Disaster 이후)
├─ server/
│  ├─ data.ts, util.ts                                 (Main Agent)
│  ├─ world/          WorldManager, ChunkManager, RegionManager, 지도 생성 워커 (World Agent)
│  ├─ match/          MatchManager(방·로비), Room(게임 루프), PlayerManager (Server Agent)
│  ├─ net/            NetworkManager (WebSocket, 메시지 검증)   (Server Agent)
│  ├─ persistence/    PersistenceManager (SQLite)               (Server Agent)
│  └─ index.ts        HTTP 정적 서버 + WS 진입점                (Server Agent)
├─ client/src/        React 메뉴/로비/출생 선택 + Canvas 2.5D 엔진 (Design Agent)
├─ public/            index.html, dist/(빌드 결과)              (Design Agent)
├─ tests/             봇 클라이언트, 부하 테스트, Playwright E2E (QA Agent)
├─ tools/             지도 미리보기 등 개발 도구                (World Agent)
└─ docs/              설계·개발 기록                            (Main Agent)
```

Game Agent(직업·성장·전투·차량)와 Disaster Agent(재난 디렉터)는 Phase 2·3에서 투입한다.
`data/items.json, vehicles.json, npcs.json, disasters.json, loot.json` 은 **해당 Phase용으로 미리 작성한 데이터이며 Phase 1 코드에는 연결되어 있지 않다.**

## 3. 런타임 구성

- 서버: 단일 Node 프로세스. 방(Room)마다 20Hz 시뮬레이션 루프, 10Hz 스냅샷.
- 지도 생성: 방 생성 즉시 `worker_threads` 워커에서 시드 기반 생성(약 8초). 생성 중 방 단계 = `generating`. 메인 스레드는 막히지 않는다.
- 저장소: `var/survive.db` (node:sqlite). Phase 1에서는 게스트 프로필(guestId, guestKey, name)만. Phase 4에서 악명/범죄 기록 테이블 추가.
- 클라이언트: `public/index.html` + `public/dist/app.js` (esbuild 번들). 같은 오리진의 `/ws` 로 WebSocket 접속.
- 데이터: 클라이언트는 `/data/regions.json`, `/data/geo.json` 을 HTTP로 읽는다 (서버는 `data/` 중 화이트리스트 파일만 제공).

## 4. 좌표계

- 월드 단위 = 타일. `WORLD_W x WORLD_H = 1920 x 3328`, 청크 32x32 (60 x 104 청크). 청크 키 = `cx + cy * CHUNKS_X`.
- 1타일 ≈ 0.19km(게임용 압축 거리). 위경도→타일: `lonToX/latToY` (shared/constants.ts).
- 아이소메트릭 투영 (클라이언트 전용): `sx = (x - y) * TW/2`, `sy = (x + y) * TH/2`, 기준 `TW=32, TH=16` 픽셀, 기본 줌 2배.
- 깊이(그리기 순서) = `x + y` (같으면 x).

## 5. 이동 동기화 (서버 권한 + 클라이언트 예측)

1. 클라이언트는 50ms(20Hz)마다 `input {seq, mx, my, run, aim}` 전송. `mx,my ∈ [-1,1]` 은 **월드 좌표계** 이동 벡터(화면 WASD를 클라이언트가 아이소 회전해서 변환), 길이 ≤ 1.
2. 서버는 플레이어별 입력 큐에서 틱(50ms)마다 1개 처리 (큐가 6개 이상 쌓이면 오래된 것부터 버려 지연 누적 방지, 비어 있으면 정지). 이동 = `shared/physics.ts moveCircle(get, x, y, mx*speed*dt, my*speed*dt, PLAYER_RADIUS, 'walk')`, 속도 = `WALK_SPEED` 또는 `RUN_SPEED`. 입력 벡터 길이는 서버에서 1로 클램프(속도 조작 방지).
3. 스냅샷 `ack` = 마지막으로 처리한 seq. 클라이언트는 서버 위치에서 `seq > ack` 입력을 같은 물리 함수로 재적용(재조정)하고, 렌더 위치는 오차를 부드럽게 보간한다.
4. 다른 플레이어는 100ms 지연 보간.

## 6. 방(매치) 생명주기

`generating → lobby → countdown(5초) → playing → ended`

- 모드: `multi`(공개/비공개 멀티), `friends`(비공개, 방 코드), `practice`(연습 모드: 1인, 다른 사람 참가 불가, UI에 "연습 모드" 상시 표시).
- 시작 조건: 멀티/친구 방은 접속 인원 ≥ `minPlayers`(기본 2, 환경변수 `MIN_PLAYERS`) 이고 전원 준비 → 자동 카운트다운. 방장은 인원 조건만 충족하면 강제 시작 가능. 연습 모드는 1명으로 시작.
- 빠른 매칭: 공개 `multi` 방 중 `lobby/generating` 단계이고 자리가 있는 방에 참가, 없으면 새로 생성.
- 게임 중 참가: Phase 1에서는 `playing` 단계 방에도 참가 가능(난입) — 출생 선택부터 시작.
- 세션: 시작 후 `SESSION_SEC`(30분) 경과 시 `ended` + `sessionEnd`. **패배/결과 판정은 Phase 5.**
- 재접속: 프로필 guestId 가 방에 남아 있으면 `welcome.resumeRoom` 으로 안내 → `joinRoom` 하면 기존 캐릭터를 이어받는다. 연결이 끊긴 캐릭터는 방이 끝날 때까지 서버에 보존(Phase 1에선 월드에서 숨김).
- 빈 방은 2분 뒤 정리.

## 7. 프로토콜

`shared/protocol.ts` 가 단일 진실 원천. 모든 메시지는 서버에서 형식·길이·범위를 검증한다(문자열 길이 제한, 숫자 NaN/범위, 초당 메시지 수 제한).

## 8. World API (World Agent 제공 → Server Agent 사용)

```ts
// server/world/World.ts
class World {
  static create(seed: number, onProgress?: (msg: string) => void): Promise<World>; // 워커에서 생성
  readonly seed: number; readonly tiles: Uint8Array; readonly gen: MapGen; // gen.tiles === tiles
  get(x: number, y: number): number;          // 범위 밖 = T.DEEP
  set(x: number, y: number, t: number): void; // 청크 버전 증가 + dirty 등록 (Phase 3 재난용)
  chunkVersion(key: number): number;
  encodeChunk(key: number): string;           // 32*32 바이트 base64
  takeDirtyChunks(): number[];
  overview(): { w: number; h: number; data: string };      // OVERVIEW_SCALE 다운샘플 타일 ID, base64
  buildingsPacked(): { buildings: number[]; types: string[] }; // protocol gameStart 형식
  placeName(x: number, y: number): string;    // "서울", "원주", "교외" 등
  regionIdAt(x: number, y: number): string | null;
  spawnPoint(regionId: string, avoid: { x: number; y: number }[], rng?: () => number): { x: number; y: number } | null;
}
```

## 9. 모듈 로드맵 (지시서 29절 매핑)

| 모듈 | 위치 | Phase |
|---|---|---|
| WorldManager / ChunkManager / RegionManager | server/world | 1 |
| MatchManager / NetworkManager / PlayerManager | server/match, server/net | 1 |
| PersistenceManager | server/persistence | 1 (프로필) → 4 (악명) |
| ProfessionSystem, SurvivalSystem, InventorySystem, LootSystem, VehicleSystem, CombatSystem | server/game | 2 |
| DisasterManager, DisasterDirector, NPCManager, NotificationSystem | server/disaster, server/npc | 3 |
| PartySystem, CrimeSystem, ReputationSystem, MapTracker | server/social | 4 |
| BossSystem, ResultSystem | server/boss | 5 |

---

# Phase 2 계약 (Main Agent, 2026-12-03)

기준선: Phase 2 착수 전 `npm test` 79/79 통과, 실제 브라우저 E2E 17/17(절차·실제 지도 모두).

## P2-1. 파일 소유권 (동시 수정 금지)

| 에이전트 | 소유 파일 |
|---|---|
| Main | `shared/protocol.ts`, `shared/tiles.ts`, `shared/constants.ts`, `shared/movement.ts`, `shared/physics.ts`, `docs/ARCHITECTURE.md`, `README.md`, `docs/DEVLOG.md` |
| Game | `server/game/**`(신규), `shared/vehicle.ts`(신규), `data/professions.json`(신규), `data/balance.json`(신규), `data/items.json`·`loot.json`·`vehicles.json`(밸런스 수정), `docs/PHASE2_BALANCE.md`(신규), `tests/game.test.ts`(신규) |
| World | `server/world/**`, `tools/**`, `data/processed/**`, `data/regions.json`, `data/geo.json`, `docs/DATA_PIPELINE.md`, `tests/world.test.ts`, `tests/pipeline.test.ts` |
| Server | `server/match/**`, `server/net/**`, `server/index.ts`, `server/persistence/**`, `tests/bot.ts`, `tests/smoke2.ts`, `tests/explore.ts` |
| Design | `client/**`, `public/**` |
| QA | `tests/run.ts`, `tests/load20.ts`, `tests/e2e*.py`, 신규 QA 테스트, `docs/TEST_REPORT.md` |

## P2-2. 신규 공용 요소 (Main 작성 완료)
- `shared/tiles.ts`: 가구 타일 `F_SHELF … F_DESK`(29~41, 통과 불가), `WRECK`(42, 버려진 차량 잔해: 차량 불가·도보 느림), `isFurniture()`.
- `shared/movement.ts`: `footSpeed(run, canRun, sm, tile)` — 서버 이동과 클라이언트 예측이 **반드시** 이 함수를 쓴다. 서버는 `snap.me.sm`, `snap.me.cr` 로 배율을 알려준다.
- `shared/protocol.ts`: `SelfState`, `Stats`, `ItemStack(uid)`, `BoxRef/BoxView`, `Action`(act/actResult), `fx`, `death`, 확장 `EntSnap`(p/v/c/d/t), 확장 `input`(thr/steer/brake), `spawn.profession`.

## P2-3. World → Game 데이터 (World Agent 제공)
- `MapGen.containers[i]` 에 **`id`(= 배열 인덱스, 시드 고정)**, **`furn`(가구 타일 ID)** 추가. 컨테이너는 가구 타일 위에 놓이며, 플레이어는 인접한 걸을 수 있는 타일에서 조사한다. 모든 컨테이너는 그 건물의 문에서 도보로 닿을 수 있어야 한다(검사 포함).
- 시설별 가구 배치(편의점: 진열대·냉장고·계산대 / 병원: 약품 보관함·병상 / 주유소: 주유기(옥외 F_PUMP)·공구함 / 경찰서: 보관함·장비 상자 / 공장: 공구함·장비 상자 / 시장: 판매대 / 주택·아파트: 침대·소파·식탁·냉장고 …).
- `MapGen.vehicles[i]` 를 그대로 차량 엔티티 초기값으로 쓴다(인덱스 = 차량 id 기반). 서울 도심 버려진 차량은 `WRECK` 타일로 배치.
- 차량 길이·폭(vehicles.json `len`,`wid`)은 **기준 단위**이므로 Game은 `MAP_SCALE`을 곱해 쓴다.

## P2-4. GameSim 인터페이스 (Game Agent 구현 → Server Agent 통합)

```ts
// server/game/GameSim.ts
export interface SimInput { seq: number; mx: number; my: number; run: boolean; aim: number; thr?: number; steer?: number; brake?: boolean }
export interface SimEvent { to: number | 'all' | { near: { x: number; y: number; r: number } }; msg: S2C }
export class GameSim {
  constructor(world: World, opts: { seed: number; practice: boolean; now: () => number /* 서버 경과 초 */ });
  // 캐릭터 수명주기 (pid = Room 의 플레이어 id)
  spawn(pid: number, name: string, region: string, profession: ProfessionId): { ok: boolean; msg?: string; x?: number; y?: number };
  canSpawn(pid: number): { ok: boolean; waitSec?: number }; // 재출생 대기
  hasCharacter(pid: number): boolean;
  remove(pid: number): void;                    // 방 퇴장: 소지품은 떨어뜨림(드롭 컨테이너)
  setConnected(pid: number, connected: boolean): void; // 끊김 규칙은 P2-6
  // 틱
  applyInput(pid: number, inp: SimInput, dt: number): void; // 도보 이동(footSpeed + 충돌) 또는 운전 입력 반영
  tick(dt: number): void;                       // 생존·버프·작업 진행·차량 물리·사망 처리 (20Hz)
  handleAction(pid: number, a: Action): { ok: boolean; msg?: string };
  // 동기화
  me(pid: number): Pick<MeSnap, 'x' | 'y' | 'alive' | 'st' | 'sm' | 'cr' | 'veh'> | null;
  playerView(pid: number): Omit<EntSnap, 'n'> | null;  // 다른 사람에게 보일 외형(위치·각도·이동·직업·장비·탑승)
  worldEntsNear(x: number, y: number, r: number): EntSnap[]; // 차량·컨테이너·드롭·표적
  takeSelf(pid: number): SelfState | null;      // 변경됐을 때만 값, 아니면 null
  takeBox(pid: number): BoxView | 'closed' | null; // 열린 상자 변경분
  drainEvents(): SimEvent[];                    // fx, toast, death 등
  stats(): { vehicles: number; containersOpened: number; drops: number };
}
```
- 위치의 주인은 **GameSim**. `PlayerManager`는 입력 큐·청크 구독·스냅샷 조립만 하고, 이동은 `sim.applyInput` 에 위임한다.
- 입력 큐 규칙(Phase 1)은 유지: 틱마다 1개 처리, `ack`=마지막 처리 seq. 운전 중에는 운전자 입력이 차량 입력이 되고, 승객 입력의 이동 성분은 무시한다.
- 클라이언트 예측: 도보는 `footSpeed` + `moveCircle` 재적용. 운전은 `shared/vehicle.ts`의 `stepVehicle`(Game 작성, 결정적 함수)로 예측하거나 보간만 해도 된다(Design 판단, 문서화).

## P2-5. 동기화·보안 규칙
- 전체 인벤토리(`self`)와 열린 상자(`box`)는 **본인에게만**. 다른 사람에게는 `EntSnap` 외형만.
- 컨테이너·차량·드롭 엔티티는 `VIEW_RADIUS` 안의 것만 스냅샷에 넣는다.
- 상자 조작은 서버에서 거리(≤ 2.2타일, 차량 트렁크는 차체 기준 ≤ 3), 시야(`lineClear`, 가구 자체는 제외), 살아있음, 탑승 여부를 매번 검증.
- 동일 아이템 동시 획득: 서버 단일 스레드 순서대로 처리 — 먼저 처리된 요청만 성공, 나머지는 `actResult ok:false`.
- `act` 는 초당 20개 제한, `rid` 중복은 무시(같은 rid 재전송 시 첫 결과만 유효).

## P2-6. 끊김·재접속·난입
- 끊김 중 캐릭터: 월드에서 숨김 + 이동 정지, 생존 상태 감소는 **계속**(회복 악용 방지, 감소율 50%), 사망 가능.
- 운전 중 끊기면 차량은 브레이크로 정지하고 운전자는 하차 처리(안전 지점), 승객도 하차.
- 재접속 시 캐릭터·직업·숙련도·생존 상태·인벤토리·퀵슬롯·장비·버프·위치·사망/재출생 상태 그대로. 직업 시작 장비는 **출생 시 1회만** 지급.
- 신규 난입은 게임 시작 후 `JOIN_CUTOFF_SEC`(기본 300초)까지만. 기존 플레이어 재접속은 제한 없음.

## P2-7. 사망·재출생
- hp ≤ 0 → 사망 1회 처리(멱등): 이동 중지, 하차, 인벤토리·장비 전부 드롭 컨테이너('d')로, 숙련도·버프 초기화, `death` 메시지, `respawnAt = now + RESPAWN_SEC(20, balance.json)`.
- 재출생은 출생 지역 + 직업 재선택. 서버 시간·월드 상태(열린 컨테이너, 차량 위치)는 유지.
- Phase 4 악명/범죄 기록은 캐릭터가 아니라 프로필(PersistenceManager)에 붙일 것 — 캐릭터 초기화와 분리.

## P2.5. Phase 2.5 추가 인터페이스
- **gameStart 선택 필드:** `buildingRegions[]`(건물 순서별 지역 인덱스, -1 = 지역 밖), `regionIds[]`, `wrecks[]`([x,y,w,h,dir] 평탄화, 1대 = 렌더 오브젝트 1개, 충돌은 같은 칸의 WRECK 타일). 이전 클라이언트는 이 필드를 무시한다.
- **pong 선택 필드:** `tk`(방 틱 Hz·처리시간 avg/p95/p99/max·스냅샷 간격), `bo`/`bi`(이 연결 누적 송수신 바이트).
- **MapGen:**
  - `wrecks`, `stats.facilities`(보충 로그), `stats.access`, `stats.seoulWrecks`
  - `ContainerSpawn.specialty` → `ContainerEnt.specialty`(LootSystem 보장 규칙)
- **`server/world/access.ts`:** 서버 이동·조사 조건과 같은 접근성 판정. 지도 생성 최종 검증과 `tools/facilityCheck.ts`가 함께 쓴다.
- **`server/match/TickStats.ts`:** 방 틱 처리시간·간격·스냅샷 간격 분포(최근 60초). `/api/health.tick[]`과 F3에 쓴다.
- **클라이언트:**
  - `useSel(selector)`: 얕은 비교 구독. 선택자는 평평한 값만 돌려준다.
  - `Engine.viewPos()`: 표시용 보간 위치. 게임 판정에는 `renderPos()`를 쓴다.
  - 미로드 청크는 예측에서 막힘으로 처리한다.
- **실행:** 기본 HOST `127.0.0.1`(LAN은 `HOST=0.0.0.0`). `SK_PID_FILE`(실행 스크립트 전용), `SK_SEED`(테스트 방 고정 시드).

# Phase 3 구조 (2026-12-03)

## P3-1. 새 모듈
| 모듈 | 역할 |
|---|---|
| `server/game/ActiveArea.ts` | 청크 활성 등급 `tierAt(x,y)` (2 활성 / 1 인접 / 0 원거리) |
| `server/game/spatial.ts` | 공간 해시 격자 `SpatialHash` (컨테이너·NPC 반경 검색) |
| `server/game/ActiveArea.ts` `NoiseSystem` | 게임 내 소음 `emit` / `loudestAt` (같은 출처 하나로 갱신, 만료, 상한) |
| `server/disaster/*` | 재난 (`docs/DISASTER_SYSTEM.md`) |
| `server/npc/*` | NPC (`docs/NPC_SYSTEM.md`) |
| `shared/disaster.ts` | 재난 진행 단계·강도 공용 식 |

## P3-2. SimCore 연결 지점
- `core.env`: `ambientAt` `gripAt` `vehicleSpeed` `pumpsWork` `zone` `lootMul` — 기본값은 재난 없음. `DisasterManager` 가 덮어쓴다.
- `core.active`, `core.noise`, `core.npcs`(NpcManager | null), `core.perf`(활성·NPC·경로·재난 처리 시간).
- 피해는 모두 `applyDamage(core, c, amount, cause, opts)` 한 경로 (원인: `npc` `disaster` `drowning` `environment` …, `player` 는 Phase 4).
- 틱 순서 (`GameSim.tick`): 입력(Room 이 먼저 적용) → 활성 영역·소음 정리(0.5초마다) → 차량 → 재난(`disasters.tick`) → NPC(`npcs.tick`) → 캐릭터 생존 상태 → 표적 등.

## P3-3. 프로토콜 추가
- S2C `disasters` (1Hz 이하, 바뀔 때만), FxKind `lightning` `shot` `npcHit` `npcDie` `bite`.
- `EntSnap.k` 에 `'n'`(NPC). C2S Action `{k:'talk', npc}` (서버가 존재·거리 2.2·벽 검증).
- `/data/npcs.json` 화이트리스트 추가.

## P3-4. GameSim 옵션·환경 변수
- `new GameSim(world, {..., disasters, director, npcs, ambientNpcs})` — 단위 테스트는 기본 꺼짐, 실제 방은 켜짐.
- `SK_DISASTERS=0`, `SK_DIRECTOR=0`, `SK_NPCS=0`, `SK_AMBIENT=0`.
- 개발 훅(`SK_TEST_HOOKS=1` 전용): `disaster` `endDisaster` `disasterInfo` `timeWarp` `tile` `spawnNpc` `npcInfo` `clearNpcs`.
- Phase 3.5 QA 훅(`SK_TEST_HOOKS=1` 전용, `server/match/qaHooks.ts`): `qaSpecialty`(지역 특산품 보장 상자 ID·건물), `qaRegionBuildings`(지역 소속 건물), `qaPath`(서버 지도 + 차량 차체 장애물 기준 도보 경로 — 이동은 클라이언트 `__SK.followPath` 가 실제 키 상태로 수행), `qaMe`. 일반 실행 경로·스냅샷에는 특산품 보장 정보가 없다.
- `GameSim.handleAction` 은 사망·**끊김** 상태 캐릭터의 행동을 거부한다(Phase 3.5).

## P3-5. 방 루프
`Room.startLoop`: 목표 시각을 따라가는 `setTimeout` 루프 (밀린 틱 최대 4개 따라잡기, 더 밀리면 포기). `setInterval` 은 Windows 에서 50ms 요청이 57~59ms 가 되어 고정 dt 시뮬레이션이 느려졌다.

# Phase 5 구조 (2026-12-04)

## P5-1. 새 모듈
| 모듈 | 역할 |
|---|---|
| `server/final/config.ts` | `data/phase5.json`(밸런스, 서버 전용)·`data/story.json`(문구, 클라이언트 공개) 로더, 환경 변수 |
| `server/final/Arena.ts` | 통제센터 배치(휴전 구역·전투 공간·장치·버튼·출입구) + 도보 BFS 도달성·보스 크기 검증 |
| `server/final/FinalSim.ts` | 단계 상태 기계·보스 AI·공격 예고·장치·버튼·휴전 판정·기여도 집계 (`GameSim.final`) |
| `server/final/MatchOutcome.ts` | sessionId·승리 대상·승패 1회 확정·시상·업적·저장/재시도·수신자별 결과 (`Room.outcome`) |
| `client/src/game/final.ts` | 바닥(구역·장치·버튼)·예고·보스 오라·지도 표시, 상호작용 대상 |
| `client/src/ui/Final.tsx` | 접속 안내(뉴스→경고→목표), J 목표 안내, 목표 추적기, 보스 HUD, 엔딩, 결과 화면 |

상세 규칙: `docs/BOSS_SYSTEM.md`, `docs/MATCH_OUTCOME_SYSTEM.md`, `docs/ACHIEVEMENT_SYSTEM.md`, `docs/DATABASE_MIGRATION.md`, 밸런스 `docs/PHASE5_BALANCE.md`.

## P5-2. 연결 지점
- **SimCore**
  - `core.p5`(P5Hooks): `onHeal` `onPvpHit` `onNpcKill` `onLoot` `onTrade`. 기존 시스템은 이 훅만 호출하고 FinalSim을 직접 알지 못한다.
  - `core.spawnBlocked`: 출생·재출생 금지 위치.
- **NpcManager**
  - 보스는 `ai: 'boss'` NPC로 등록된다. 피해는 `NpcManager.damage`에서 `FinalSim.bossDamage`로 간다.
  - `spawnFilter`: 개방 후 구역 안 일반 NPC 생성 금지.
- **Justice**: `JusticeHost.truce(att, vic)`를 가장 먼저 검사한다. 휴전으로 막힌 공격은 근거 'truce'로 기록된다.
- **WorldMutation**: `protect(x, y)`가 개방 후 구역 안 재난 지형 변경을 막는다.
- **틱 순서**: … → 재난 → NPC → `final.tick`(보스·예고 판정·장치·버튼·기여 샘플) → 캐릭터 …
- **Room**
  - `attachFinal`이 개방·처치·버튼 완료 콜백을 연결한다.
  - 승패 확정 후 `frozen`이 되어 행동·입력·파티·거래를 거부한다. 스냅샷은 유지한다.
  - `endingSec` 뒤 `end()`.

## P5-3. 프로토콜 추가
- **S2C**
  - `final`: 단계·보스·장치·버튼·예고 `hz`. 최대 4Hz, 바뀔 때만 보낸다. 예고는 통제센터 110타일 안 또는 미출생자에게만 보낸다.
  - `outcome`: 수신자별 `MatchResult`.
  - `gameStart`에 `sessionId`·`final`(FinalInfo: bossAt·구역·장치·버튼·모드)이 붙는다.
  - `sessionEnd`에 `results`가 붙는다.
- **C2S Action**
  - `{k:'device', id:'A'|'B'}`, `{k:'button'}`, `{k:'treat', target}`.
  - 서버는 거리·벽·차량·작업·단계를 검증하고, 치료는 의료품을 서버가 고른다.
- **화이트리스트**: `/data/story.json`. `phase5.json`은 공개하지 않는다.
- **FxKind**: `shield` `bossDie` `deviceOk` `normalize` `treat`.

## P5-4. 환경 변수·개발 훅
- `SK_PHASE5=0`: Phase 5를 끈다. 30분 종료만 있는 Phase 4 동작.
- `SK_BOSS_MODE=small`: 2인 테스트 서버.
- `SK_BOSS_AT=초`: 보스 시각을 바꾼다. 이 서버의 결과는 개발 테스트로 저장된다.
- 개발 훅(`SK_TEST_HOOKS=1` 전용): `p5Info`(읽기 전용) `p5Activate` `p5BossHp` `p5Attack` `p5Kill` `p5Weak` `p5Time` `p5Tp`.
  - 읽기 전용이 아닌 훅을 쓰면 `MatchOutcome.taint`에 기록되어 결과가 개발 테스트로 저장된다(전적·업적 미반영).
  - 순간이동은 이동 기록·이동 업적에서 제외된다.

## P5-5. 클라이언트 상태
- `store`: `sessionId` `finalInfo` `final` `outcome` `intro('news'|'warn'|'brief'|null)` `showBrief` `endingDone`.
- 접속 안내는 `localStorage sk.intro.<sessionId>`로 세션당 1회만 띄운다.
  - 같은 세션에 재접속하면 다시 띄우지 않는다.
  - J로 언제든 다시 연다.
- 안내 중이거나 승패 확정 후에는 이동 입력을 보내지 않고(`typing`), 상호작용 대상도 고르지 않는다.
