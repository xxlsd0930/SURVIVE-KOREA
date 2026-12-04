// 클라이언트용 설정 데이터 (서버가 제공하는 /data/*.json)
import { lonToX, latToY } from '../../shared/constants';

export interface RegionDef {
  id: string; name: string; lon: number; lat: number; radius: number; style: string; difficulty: number; danger: number;
  resource: number; vehicleDifficulty: number; specialty: string | null; tags: string[]; hazardBias: Record<string, number>; desc: string;
}
export interface GeoData { land: { name: string; pts: [number, number][] }[]; towns: [number, number, string][]; rivers: { name: string; w: number; pts: [number, number][] }[] }

export interface ItemDef {
  id: string; name: string; cat: string; grade: string; w: number; stack: number; region?: string;
  use?: { hunger?: number; thirst?: number; hp?: number; stamina?: number; fatigue?: number; infection?: number; bleedStop?: boolean; temp?: number; buff?: { type: string; sec: number; v: number } };
  weapon?: { dmg: number; range: number; cd: number; ammo?: string; pellets?: number; throw?: string };
  armor?: { slot: string; def: number; warmth: number; filter?: boolean };
  passive?: { carry?: number; light?: number; radio?: number; rest?: number };
}
export interface RecipeDef { id: string; name: string; kind?: string; in: { id: string; q: number }[]; out: { id: string; q: number } | null; time?: number; disabled?: boolean; reason?: string }
export interface ProfDef { id: string; name: string; desc: string; perks: string[]; start: string[]; color: string }

/** Phase 5 data/story.json */
export interface Story {
  opening: { tag: string; headline: string; body: string[]; newsLine: string };
  warnings: { tag: string; lines: string[] };
  briefing: { title: string; summary: string; steps: { id: string; title: string; text: string }[]; practiceNote: string; smallNote: string; cautions: string[]; controls: string };
  alerts: Record<string, string>;
  achievements: Record<string, { name: string; desc: string }>;
  awards: Record<string, string>;
}

export const data = {
  regions: [] as RegionDef[],
  geo: null as GeoData | null,
  itemNames: {} as Record<string, string>,
  items: {} as Record<string, ItemDef>,
  recipes: [] as RecipeDef[],
  professions: [] as ProfDef[],
  profFromServer: false,
  /** Phase 3 NPC 이름 (data/npcs.json) */
  npcNames: { zombie: '감염자', runner: '질주 감염자', brute: '변이 감염자', raider: '약탈자', armed: '무장 집단원', rioter: '폭도', monster: '정체불명의 괴생명체', civilian: '시민', survivor: '생존자', merchant: '상인', medic: '의료진', rescuer: '구조대원' } as Record<string, string>,
  /** Phase 5 게임 내 서사 문구 (data/story.json — 오프닝 뉴스·경고·목표 안내·경보·업적 이름) */
  story: null as Story | null,
  loaded: false,
};

/** 직업 정적 표 — /data/professions.json 이 없을 때만 사용하는 폴백 */
export const PROF_FALLBACK: ProfDef[] = [
  { id: 'soldier', name: '군인', desc: '훈련으로 다져진 전투 전문가.', perks: ['전투 숙련도 시작 보너스', '무기 피해·내구도 보너스'], start: ['쇠파이프', '붕대', '생수', '통조림'], color: '#5a6a3a' },
  { id: 'police', name: '경찰', desc: '질서를 지키던 사람. 맞아도 잘 버틴다.', perks: ['전투·방어 보너스', '받는 피해 감소'], start: ['삼단봉', '붕대', '생수', '삼각김밥'], color: '#2a3f6a' },
  { id: 'doctor', name: '의사', desc: '붕대 하나로도 사람을 살린다.', perks: ['치료 효율 증가', '의학 숙련도 시작 보너스'], start: ['붕대', '진통제', '생수', '삼각김밥'], color: '#e8e8e2' },
  { id: 'mechanic', name: '정비사', desc: '엔진 소리만 들어도 고장을 안다.', perks: ['차량 수리 효율', '연료 효율 증가'], start: ['수리도구', '생수', '컵라면'], color: '#4a5a6a' },
  { id: 'firefighter', name: '소방관', desc: '불길 속으로 뛰어들던 체력.', perks: ['최대 체력 증가', '화재 저항 (Phase 3 재난 연동)'], start: ['붕대', '생수', '통조림'], color: '#d06a1c' },
  { id: 'athlete', name: '운동선수', desc: '지치지 않는 다리.', perks: ['스태미나 증가', '지구력 성장 보너스'], start: ['에너지 드링크', '생수', '초콜릿'], color: '#c03a3a' },
  { id: 'farmer', name: '농부', desc: '땅에서 먹을 것을 찾는 법을 안다.', perks: ['식량 회복량 증가', '농가 파밍 보너스'], start: ['감자', '생수', '배추'], color: '#7a6a3a' },
  { id: 'courier', name: '배달기사', desc: '도로 위에서는 누구보다 빠르다.', perks: ['운전 숙련도 시작 보너스', '차량 이동 효율'], start: ['에너지 드링크', '생수', '컵라면'], color: '#2a8a6a' },
  { id: 'engineer', name: '엔지니어', desc: '고철도 쓸모 있게 만든다.', perks: ['제작 효율 증가', '장비 수리 효율'], start: ['덕트테이프', '고철', '생수', '삼각김밥'], color: '#6a5a8a' },
  { id: 'unemployed', name: '무직', desc: '가진 건 없지만 뭐든 빨리 배운다.', perks: ['모든 행동 경험치 보너스'], start: ['생수', '과자'], color: '#6a6a6a' },
];
const PROF_COLOR: Record<string, string> = Object.fromEntries(PROF_FALLBACK.map(p => [p.id, p.color]));
export const profName = (id: string | null | undefined) => data.professions.find(p => p.id === id)?.name || PROF_FALLBACK.find(p => p.id === id)?.name || (id || '—');

/** 전투/거점 시스템이 아직 없어 비활성화하는 제작법 (서버 결과가 최종) */
const DISABLED_RECIPES: Record<string, string> = {
  r_molotov: '화염 무기는 재난·전투 시스템과 함께 활성화 (Phase 3·4)',
  r_base_kit: '간이 거점 시스템 구현 후 활성화 (Phase 7)',
};

// items.json 을 못 받을 때의 대체 이름
const FALLBACK_ITEMS: Record<string, string> = {
  busan_eomuk: '부산 어묵', incheon_jjajang: '인천 짜장면', daegu_apple: '대구 사과', daejeon_bread: '대전 특산 빵', ulsan_pear: '울산 배',
  gwangju_tteokgalbi: '광주 떡갈비', suwon_galbi: '수원 왕갈비', namyangju_pear: '남양주 먹골배', chuncheon_dakgalbi: '춘천 닭갈비',
  gangneung_coffee: '강릉 커피', cheonan_hodu: '천안 호두과자', jeonju_bibimbap: '전주 비빔밥', yeosu_gatkimchi: '여수 갓김치',
  mokpo_nakji: '목포 세발낙지', pohang_gwamegi: '포항 과메기', gyeongju_bread: '경주빵', jeju_gyul: '제주 감귤',
};

export const HAZARD_NAMES: Record<string, string> = {
  earthquake: '지진', tsunami: '쓰나미', typhoon: '태풍', flood: '홍수', landslide: '산사태', wildfire: '산불', heatwave: '폭염',
  blizzard: '폭설', sinkhole: '싱크홀', lightning: '낙뢰', drought: '가뭄', ashfall: '화산재', zombie: '좀비 바이러스', coup: '가상 쿠데타',
  riot: '사회 붕괴·폭동', raiders: '약탈자 집단', blackout: '정전', comms: '통신망 마비', epidemic: '전염병', industrial: '산업시설 붕괴',
  famine: '식량 부족', traffic: '교통망 마비', monster: '괴생명체',
};

export const PHASE1_DETAILED = new Set(['seoul', 'namyangju', 'daejeon', 'busan']);

export async function loadData() {
  if (data.loaded) return;
  const get = async (f: string) => { const r = await fetch(`/data/${f}`); if (!r.ok) throw new Error(f); return r.json(); };
  try { data.regions = (await get('regions.json')).regions; } catch { data.regions = []; }
  try { data.geo = await get('geo.json'); } catch { data.geo = null; }
  try { for (const n of (await get('npcs.json')).npcs) data.npcNames[n.id] = n.name; } catch { /* 기본 이름표 사용 */ }
  try { data.story = await get('story.json'); } catch { data.story = null; }
  try {
    const it = await get('items.json');
    for (const i of it.items) { data.itemNames[i.id] = i.name; data.items[i.id] = i; }
    data.recipes = (it.recipes || []).map((r: RecipeDef & { enabled?: boolean; disabledReason?: string }) => ({ ...r, disabled: r.disabled ?? (r.enabled === false || !!DISABLED_RECIPES[r.id]), reason: r.reason ?? r.disabledReason ?? DISABLED_RECIPES[r.id] }));
  } catch { Object.assign(data.itemNames, FALLBACK_ITEMS); }
  // 직업 (Game Agent의 data/professions.json; 없으면 정적 표)
  try {
    const pj = await get('professions.json');
    const list: any[] = pj.professions || pj;
    data.professions = list.map((p: any) => {
      const fb = PROF_FALLBACK.find(f => f.id === p.id);
      // start 형식: "id" | {id,q} | [id, q, 내구도?]
      const startItems: string[] = (p.start || p.startItems || p.items || []).map((x: any) => {
        if (typeof x === 'string') return itemName(x);
        const id = Array.isArray(x) ? x[0] : x.id, q = Array.isArray(x) ? x[1] ?? 1 : x.q ?? 1;
        return `${itemName(id)}${q > 1 ? ` ×${q}` : ''}`;
      });
      return { id: p.id, name: p.name || fb?.name || p.id, desc: p.desc || fb?.desc || '', perks: p.perks || p.bonusText || fb?.perks || [], start: startItems.length ? startItems : fb?.start || [], color: p.color || PROF_COLOR[p.id] || '#666' };
    });
    data.profFromServer = true;
  } catch { data.professions = PROF_FALLBACK; }
  // 제작 소요시간은 items.json recipes[].time 사용 (balance.json 은 서버 비공개)
  data.loaded = true;
}

export const itemName = (id: string | null) => (id ? data.itemNames[id] || FALLBACK_ITEMS[id] || id : '없음');
export const regionXY = (r: RegionDef) => ({ x: lonToX(r.lon), y: latToY(r.lat) });

const CAR_TILES_PER_SEC = 7.5;
export function travelToSeoulSec(r: RegionDef): number {
  const s = data.regions.find(q => q.id === 'seoul');
  if (!s || r.id === 'seoul') return 0;
  const a = regionXY(r), b = regionXY(s);
  return (Math.hypot(a.x - b.x, a.y - b.y) * 1.25) / CAR_TILES_PER_SEC;
}

export function topHazards(r: RegionDef, n = 2): string[] {
  return Object.entries(r.hazardBias || {}).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => HAZARD_NAMES[k] || k);
}

const LEVEL = ['매우 쉬움', '쉬움', '보통', '어려움', '매우 어려움'];
export const levelName = (v: number) => LEVEL[Math.max(0, Math.min(4, Math.round(v) - 1))];

export const GRADE_COLOR: Record<string, string> = { common: '#9a9a92', advanced: '#5fbf5a', rare: '#4a8cff', legendary: '#c78cff' };
export const GRADE_NAME: Record<string, string> = { common: '일반', advanced: '고급', rare: '희귀', legendary: '전설' };
export const CAT_NAME: Record<string, string> = { food: '음식', drink: '음료', med: '의료품', weapon: '무기', ammo: '탄약', armor: '방어구', material: '재료', part: '부품', tool: '도구', fuel: '연료', special: '지역 특산품' };

/** 지역 특산품 문구 (서버 fx.text 가 오면 그걸 우선) */
export const SPECIAL_LINES: Record<string, string> = {
  busan_eomuk: '부산 생존자의 든든한 한 끼.', daejeon_bread: '대전에서는 빵이 곧 생명이다.', gangneung_coffee: '재앙이 와도 커피는 포기 못 하지.',
  jeju_gyul: '새콤달콤, 제주 바람 한 모금.', namyangju_pear: '먹골배 한 입에 갈증이 싹.', daegu_apple: '분지의 햇볕을 머금은 사과.',
  jeonju_bibimbap: '비빔밥 한 그릇이면 하루를 버틴다.', pohang_gwamegi: '겨울 바닷바람으로 말린 든든함.', suwon_galbi: '왕갈비 먹고 힘이 솟는다!',
  chuncheon_dakgalbi: '철판 위 닭갈비, 몸이 따뜻해진다.', cheonan_hodu: '휴게소 호두과자는 진리.', yeosu_gatkimchi: '알싸한 갓김치에 정신이 번쩍.',
  ulsan_pear: '시원한 울산 배즙이 몸에 스민다.', incheon_jjajang: '재난 중에도 짜장면은 맛있다.', gwangju_tteokgalbi: '떡갈비 한 점에 기운이 난다.',
  mokpo_nakji: '세발낙지의 기운이 온몸에!', gyeongju_bread: '천년 고도의 달콤한 팥소.',
};

/** 아이템 설명·효과 문장 생성 (items.json 에 설명 필드가 없으므로) */
export function itemDesc(id: string): string[] {
  const d = data.items[id];
  if (!d) return [];
  const out: string[] = [];
  const u = d.use;
  if (u) {
    const parts: string[] = [];
    if (u.hunger) parts.push(`포만감 ${u.hunger > 0 ? '+' : ''}${u.hunger}`);
    if (u.thirst) parts.push(`수분 ${u.thirst > 0 ? '+' : ''}${u.thirst}`);
    if (u.hp) parts.push(`체력 +${u.hp}`);
    if (u.stamina) parts.push(`스태미나 +${u.stamina}`);
    if (u.fatigue) parts.push(`피로 ${u.fatigue}`);
    if (u.infection) parts.push(`감염 ${u.infection > 0 ? '+' : ''}${u.infection}`);
    if (u.temp) parts.push(`체온 +${u.temp}`);
    if (u.bleedStop) parts.push('지혈');
    if (parts.length) out.push(parts.join(' · '));
    if (u.buff) out.push(`버프: ${BUFF_NAME[u.buff.type] || u.buff.type} ${u.buff.sec}초`);
  }
  if (d.weapon) out.push(d.weapon.throw ? `투척 무기 · 사거리 ${d.weapon.range}` : `피해 ${d.weapon.dmg}${d.weapon.pellets ? `×${d.weapon.pellets}` : ''} · 사거리 ${d.weapon.range} · ${d.weapon.ammo ? `탄약: ${itemName(d.weapon.ammo)}` : '근접'}`);
  if (d.armor) out.push(`${d.armor.slot === 'head' ? '머리' : '몸'} 방어 ${Math.round(d.armor.def * 100)}%${d.armor.warmth ? ` · 보온 +${d.armor.warmth}` : ''}${d.armor.filter ? ' · 방역 필터' : ''}`);
  if (d.passive?.carry) out.push(`소지 무게 +${d.passive.carry}kg (가방 칸에 장착)`);
  if (d.passive?.light) out.push('밤 시야 확대');
  if (d.cat === 'fuel') out.push('차량에 연료 주입 (E 차량 메뉴)');
  if (d.cat === 'part') out.push('차량 수리 재료');
  if (id === 'toolkit') out.push('차량·장비 수리');
  if (d.cat === 'special' && SPECIAL_LINES[id]) out.push(`“${SPECIAL_LINES[id]}”`);
  return out;
}
export const BUFF_NAME: Record<string, string> = { regen: '체력 재생', stamina: '스태미나 회복', strength: '근력 강화', warm: '보온', energy: '활력' };
