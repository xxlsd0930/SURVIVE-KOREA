// 타일 정의 — 서버/클라이언트 공용.
// 새 타일을 추가할 때는 이 표만 수정하면 렌더링/이동 판정에 반영된다.

export const T = {
  DEEP: 0, WATER: 1, SAND: 2, GRASS: 3, FARM: 4, FOREST: 5, MOUNTAIN: 6, ROCK: 7,
  ROAD: 8, HIGHWAY: 9, BRIDGE: 10, TUNNEL: 11, FLOOR: 12, WALL: 13, DOOR: 14,
  RUBBLE: 15, FLOOD: 16, BURNT: 17, FIRE: 18, CRACK: 19, CONCRETE: 20, PIER: 21,
  RUNWAY: 22, FENCE: 23, STEEP: 24, ALLEY: 25, LANE: 26, CONTROL: 27, BARRICADE: 28,
  // ---- Phase 2: 실내 가구 (통과 불가, 일부는 파밍 컨테이너가 놓이는 자리) ----
  F_SHELF: 29, F_FRIDGE: 30, F_COUNTER: 31, F_BED: 32, F_SOFA: 33, F_TABLE: 34,
  F_CABINET: 35, F_LOCKER: 36, F_WORKBENCH: 37, F_STALL: 38, F_PUMP: 39, F_CRATE: 40, F_DESK: 41,
  // ---- Phase 2: 버려진 차량 잔해 (차량 통행 불가, 도보는 느리게 통과) ----
  WRECK: 42,
  // ---- Phase 3: 재난 동적 타일 ----
  SHALLOW: 43, // 얕은 침수 (차량 감속 통행 가능)
  CARWRECK: 44, // 사고 차량 잔해 (교통망 마비 재난 — 지도 생성 잔해 WRECK 과 구분해 타일 자체로 그린다)
} as const;
export type TileId = number;

export interface TileInfo {
  name: string;
  /** 도보 통과 가능 */
  walk: boolean;
  /** 도보 속도 배율 */
  walkMul: number;
  /** 차량 통과 가능 */
  drive: boolean;
  /** 차량 속도 배율(오프로드 적응력 적용 전) */
  driveMul: number;
  /** 0=포장도로, 1=비포장(오프로드 적응력 적용) */
  offroad: 0 | 1;
  /** 선박 통행 */
  boat: boolean;
  /** 시야·총탄 차단 */
  opaque: boolean;
  /** 불이 붙을 수 있음 */
  flammable: boolean;
  /** 실내 판정 */
  indoor: boolean;
  /** 기본 색 (렌더러 폴백) */
  color: string;
}

const t = (name: string, o: Partial<TileInfo>, color: string): TileInfo => ({
  name, walk: true, walkMul: 1, drive: true, driveMul: 0.5, offroad: 1, boat: false,
  opaque: false, flammable: false, indoor: false, color, ...o,
});

export const TILES: TileInfo[] = [];
TILES[T.DEEP] = t('깊은 바다', { walk: false, drive: false, boat: true }, '#0b1a24');
TILES[T.WATER] = t('강/얕은 물', { walk: false, drive: false, boat: true }, '#16303d');
TILES[T.SAND] = t('모래사장', { walkMul: 0.85, driveMul: 0.45 }, '#5b5440');
TILES[T.GRASS] = t('풀밭', { driveMul: 0.55, flammable: true }, '#2b3524');
TILES[T.FARM] = t('농경지', { walkMul: 0.9, driveMul: 0.5, flammable: true }, '#3a3a22');
TILES[T.FOREST] = t('숲', { walkMul: 0.75, driveMul: 0.3, flammable: true }, '#1c2a1b');
TILES[T.MOUNTAIN] = t('산지', { walkMul: 0.55, driveMul: 0.18, flammable: true }, '#2e2d26');
TILES[T.ROCK] = t('암벽', { walk: false, drive: false, opaque: true }, '#3d3b36');
TILES[T.ROAD] = t('도로', { driveMul: 0.85, offroad: 0 }, '#2a2b2d');
TILES[T.HIGHWAY] = t('고속도로', { driveMul: 1, offroad: 0 }, '#232427');
TILES[T.BRIDGE] = t('교량', { driveMul: 1, offroad: 0 }, '#3b3d40');
TILES[T.TUNNEL] = t('터널', { driveMul: 0.9, offroad: 0 }, '#151515');
TILES[T.FLOOR] = t('실내 바닥', { drive: false, indoor: true }, '#3a332c');
TILES[T.WALL] = t('벽', { walk: false, drive: false, opaque: true }, '#5a5650');
TILES[T.DOOR] = t('출입문', { drive: false, indoor: true }, '#6b4a2a');
TILES[T.RUBBLE] = t('잔해', { walkMul: 0.45, drive: false }, '#4a4038');
TILES[T.FLOOD] = t('침수 지역', { walkMul: 0.4, drive: false, boat: true }, '#1d3d4f');
TILES[T.BURNT] = t('불탄 땅', { driveMul: 0.5 }, '#1a1715');
TILES[T.FIRE] = t('화재', { walkMul: 0.7, drive: false }, '#b5461a');
TILES[T.CRACK] = t('싱크홀/균열', { walk: false, drive: false }, '#050505');
TILES[T.CONCRETE] = t('콘크리트', { driveMul: 0.7, offroad: 0 }, '#34353a');
TILES[T.PIER] = t('부두', { driveMul: 0.6, offroad: 0 }, '#4a3f33');
TILES[T.RUNWAY] = t('활주로', { driveMul: 1, offroad: 0 }, '#2f3033');
TILES[T.FENCE] = t('철조망', { walk: false, drive: false }, '#55594a');
TILES[T.STEEP] = t('급경사로', { walkMul: 0.8, driveMul: 0.55, offroad: 0 }, '#2f2c2a');
TILES[T.ALLEY] = t('좁은 골목', { driveMul: 0.5, offroad: 0 }, '#29282a');
TILES[T.LANE] = t('차선', { driveMul: 1, offroad: 0 }, '#2a2b2d');
TILES[T.CONTROL] = t('통제시설 바닥', { drive: false, indoor: true }, '#2c3330');
TILES[T.BARRICADE] = t('바리케이드', { walk: false, drive: false }, '#6d5a32');
const furn = (name: string, color: string) => t(name, { walk: false, drive: false, indoor: true }, color);
TILES[T.F_SHELF] = furn('진열대', '#6b6457');
TILES[T.F_FRIDGE] = furn('냉장고', '#9aa6ad');
TILES[T.F_COUNTER] = furn('계산대', '#5d4a38');
TILES[T.F_BED] = furn('침대', '#6e5c6a');
TILES[T.F_SOFA] = furn('소파', '#5a4b3e');
TILES[T.F_TABLE] = furn('식탁', '#6a5237');
TILES[T.F_CABINET] = furn('약품 보관함', '#b9bdb8');
TILES[T.F_LOCKER] = furn('보관함', '#4f5a5f');
TILES[T.F_WORKBENCH] = furn('공구함', '#6a4a2a');
TILES[T.F_STALL] = furn('판매대', '#7a5a3a');
TILES[T.F_PUMP] = t('주유기', { walk: false, drive: false }, '#a33b2b');
TILES[T.F_CRATE] = furn('장비 상자', '#5b5a3a');
TILES[T.F_DESK] = furn('책상', '#5e4c3c');
TILES[T.WRECK] = t('버려진 차량', { walkMul: 0.6, drive: false, flammable: true }, '#3b2f2a');
TILES[T.SHALLOW] = t('얕은 침수', { walkMul: 0.7, driveMul: 0.4, offroad: 0 }, '#2f566a');
TILES[T.CARWRECK] = t('사고 차량', { walkMul: 0.6, drive: false }, '#3b2f2a');

export const isWalk = (id: number) => TILES[id]?.walk ?? false;
export const isDrive = (id: number) => TILES[id]?.drive ?? false;
export const isBoat = (id: number) => TILES[id]?.boat ?? false;
export const isOpaque = (id: number) => TILES[id]?.opaque ?? false;
export const isIndoor = (id: number) => TILES[id]?.indoor ?? false;
export const isRoadLike = (id: number) =>
  id === T.ROAD || id === T.HIGHWAY || id === T.BRIDGE || id === T.TUNNEL || id === T.LANE || id === T.STEEP || id === T.ALLEY;

/** 가구 타일 여부 (렌더러·상호작용용) */
export const isFurniture = (id: number) => id >= T.F_SHELF && id <= T.F_DESK;
