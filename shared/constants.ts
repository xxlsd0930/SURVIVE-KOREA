// 공용 상수. 월드 좌표 단위는 "타일" (1타일 ≈ 0.19km 로 압축된 게임 거리).
// 수정 지시서의 차량 이동 시간 목표(부산→서울 4~6분)에 맞춘 축척. 기준 해상도(960x1664)의 2배.
export const MAP_SCALE = 2;
export const WORLD_W = 960 * MAP_SCALE;
export const WORLD_H = 1664 * MAP_SCALE;
export const CHUNK = 32;
export const CHUNKS_X = WORLD_W / CHUNK;
export const CHUNKS_Y = WORLD_H / CHUNK;

// 위경도 → 타일 투영 (게임용 근사, 등장방형)
export const LON_MIN = 125.9;
export const LON_MAX = 129.9;
export const LAT_MIN = 33.0;
export const LAT_MAX = 38.7;
export const lonToX = (lon: number) => ((lon - LON_MIN) / (LON_MAX - LON_MIN)) * WORLD_W;
export const latToY = (lat: number) => ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * WORLD_H;
export const KM_PER_TILE = 0.38 / MAP_SCALE;

export const TICK_HZ = 20;
export const SNAPSHOT_EVERY = 2; // 10Hz 스냅샷
export const VIEW_RADIUS = 40; // 스냅샷에 포함할 엔티티 반경(타일)
export const DAY_LENGTH_SEC = 10 * 60; // 게임 내 하루 = 실시간 10분 (30분 세션 = 3일)
export const SESSION_SEC = 30 * 60; // 최대 세션 시간
export const MAX_PLAYERS = 20;

export const PLAYER_RADIUS = 0.32;
export const WALK_SPEED = 2.6; // 타일/초
export const RUN_SPEED = 4.4;
export const SPAWN_PROTECT_SEC = 120;
export const OVERVIEW_SCALE = 8; // 개요 지도: 8x8 타일 → 1픽셀

export const chunkKey = (cx: number, cy: number) => cx + cy * CHUNKS_X;
export const keyToChunk = (k: number) => [k % CHUNKS_X, Math.floor(k / CHUNKS_X)] as const;
