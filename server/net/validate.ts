// 클라이언트 메시지 검증 — 형식이 맞지 않는 메시지는 버린다 (서버 권한 구조의 첫 관문).
import type { C2S, RoomMode, Action, ProfessionId, BoxRef } from '../../shared/protocol';
import { CHUNKS_X, CHUNKS_Y } from '../../shared/constants';

export const MAX_MSG_BYTES = 16 * 1024;

const isStr = (v: unknown, max: number, min = 0): v is string => typeof v === 'string' && v.length >= min && v.length <= max;
const isNum = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const isInt = (v: unknown, lo: number, hi: number): v is number => isNum(v, lo, hi) && Number.isInteger(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const MODES: RoomMode[] = ['multi', 'friends', 'practice'];
export const PROFESSIONS: ProfessionId[] = ['soldier', 'police', 'doctor', 'mechanic', 'firefighter', 'athlete', 'farmer', 'courier', 'engineer', 'unemployed'];
const ID_MAX = 2 ** 31 - 1;
const isId = (v: unknown): v is number => isInt(v, 0, ID_MAX);
const isQty = (v: unknown): v is number => isInt(v, 1, 9999);
const PARTS = ['weapon', 'body', 'head', 'bag'] as const;

function parseBox(b: any): BoxRef | null {
  if (!b || typeof b !== 'object') return null;
  if (b.t !== 'c' && b.t !== 'v' && b.t !== 'd') return null;
  if (!isId(b.id)) return null;
  return { t: b.t, id: b.id };
}

/** Action 검증 — 모든 변형의 필드·타입·범위를 확인하고 알 수 없는 k 는 거부 */
export function parseAction(a: any): Action | null {
  if (!a || typeof a !== 'object' || typeof a.k !== 'string') return null;
  const optQ = (q: unknown) => q === undefined || isQty(q);
  switch (a.k) {
    case 'search': { const box = parseBox(a.box); return box ? { k: 'search', box } : null; }
    case 'closeBox': return { k: 'closeBox' };
    case 'take': {
      const box = parseBox(a.box);
      if (!box || !isId(a.uid) || !optQ(a.q) || (a.slot !== undefined && !isInt(a.slot, 0, 63))) return null;
      return { k: 'take', box, uid: a.uid, q: a.q, slot: a.slot };
    }
    case 'takeAll': { const box = parseBox(a.box); return box ? { k: 'takeAll', box } : null; }
    case 'put': {
      const box = parseBox(a.box);
      if (!box || !isId(a.uid) || !optQ(a.q)) return null;
      return { k: 'put', box, uid: a.uid, q: a.q };
    }
    case 'use': return isId(a.uid) ? { k: 'use', uid: a.uid } : null;
    case 'drop': return isId(a.uid) && optQ(a.q) ? { k: 'drop', uid: a.uid, q: a.q } : null;
    case 'split': return isId(a.uid) && isQty(a.q) ? { k: 'split', uid: a.uid, q: a.q } : null;
    case 'move': return isId(a.uid) && isInt(a.slot, 0, 63) ? { k: 'move', uid: a.uid, slot: a.slot } : null;
    case 'equip': return isId(a.uid) ? { k: 'equip', uid: a.uid } : null;
    case 'unequip': return PARTS.includes(a.part) ? { k: 'unequip', part: a.part } : null;
    case 'setQuick': return isInt(a.q, 0, 5) && (a.uid === null || isId(a.uid)) ? { k: 'setQuick', q: a.q, uid: a.uid } : null;
    case 'selectQuick': return isInt(a.q, 0, 5) ? { k: 'selectQuick', q: a.q } : null;
    case 'craft': return isStr(a.recipe, 40, 1) && /^[a-z0-9_]+$/.test(a.recipe) ? { k: 'craft', recipe: a.recipe } : null;
    case 'cancelJob': return { k: 'cancelJob' };
    case 'enterVehicle': return isId(a.vehicle) && (a.seat === undefined || isInt(a.seat, 0, 15)) ? { k: 'enterVehicle', vehicle: a.vehicle, seat: a.seat } : null;
    case 'exitVehicle': return { k: 'exitVehicle' };
    case 'switchSeat': return isInt(a.seat, 0, 15) ? { k: 'switchSeat', seat: a.seat } : null;
    case 'refuel': return isId(a.vehicle) ? { k: 'refuel', vehicle: a.vehicle } : null;
    case 'repairVehicle': return isId(a.vehicle) ? { k: 'repairVehicle', vehicle: a.vehicle } : null;
    case 'horn': return { k: 'horn' };
    case 'attack': return isNum(a.aim, -10, 10) ? { k: 'attack', aim: a.aim } : null;
    case 'talk': return isId(a.npc) ? { k: 'talk', npc: a.npc } : null;
    // Phase 5
    case 'device': return a.id === 'A' || a.id === 'B' ? { k: 'device', id: a.id } : null;
    case 'button': return { k: 'button' };
    case 'treat': return isInt(a.target, 1, 1_000_000) ? { k: 'treat', target: a.target } : null;
    default: return null;
  }
}

/** 원시 문자열 → 검증된 C2S 메시지 (실패 시 null) */
export function parseC2S(raw: string): C2S | null {
  if (raw.length > MAX_MSG_BYTES) return null;
  let m: any;
  try { m = JSON.parse(raw); } catch { return null; }
  if (!m || typeof m !== 'object' || typeof m.t !== 'string') return null;
  switch (m.t) {
    case 'hello':
      if (!isStr(m.name, 40)) return null;
      if (m.guestId !== undefined && !isStr(m.guestId, 64)) return null;
      if (m.guestKey !== undefined && !isStr(m.guestKey, 64)) return null;
      if (m.recover !== undefined && !isBool(m.recover)) return null;
      return { t: 'hello', name: m.name, guestId: m.guestId, guestKey: m.guestKey, ...(m.recover ? { recover: true } : {}) };
    case 'setName':
      return isStr(m.name, 40) ? { t: 'setName', name: m.name } : null;
    case 'listRooms': return { t: 'listRooms' };
    case 'quickMatch': return { t: 'quickMatch' };
    case 'createRoom':
      if (!isStr(m.name, 30) || !MODES.includes(m.mode) || !isBool(m.isPublic)) return null;
      return { t: 'createRoom', name: m.name, mode: m.mode, isPublic: m.isPublic };
    case 'joinRoom':
      if (m.roomId !== undefined && !isStr(m.roomId, 40, 1)) return null;
      if (m.code !== undefined && !isStr(m.code, 12, 1)) return null;
      if (m.roomId === undefined && m.code === undefined) return null;
      return { t: 'joinRoom', roomId: m.roomId, code: m.code };
    case 'leaveRoom': return { t: 'leaveRoom' };
    case 'setReady': return isBool(m.ready) ? { t: 'setReady', ready: m.ready } : null;
    case 'startGame': return { t: 'startGame' };
    case 'spawn':
      if (!isStr(m.region, 32, 1)) return null;
      if (m.profession !== undefined && !PROFESSIONS.includes(m.profession)) return null;
      return { t: 'spawn', region: m.region, profession: m.profession };
    case 'input': {
      if (!isInt(m.seq, 0, 2 ** 31) || !isNum(m.mx, -1.5, 1.5) || !isNum(m.my, -1.5, 1.5) || !isBool(m.run) || !isNum(m.aim, -10, 10)) return null;
      if (m.thr !== undefined && !isNum(m.thr, -1, 1)) return null;
      if (m.steer !== undefined && !isNum(m.steer, -1, 1)) return null;
      if (m.brake !== undefined && !isBool(m.brake)) return null;
      const out: Extract<C2S, { t: 'input' }> = { t: 'input', seq: m.seq, mx: m.mx, my: m.my, run: m.run, aim: m.aim };
      if (m.thr !== undefined) out.thr = m.thr;
      if (m.steer !== undefined) out.steer = m.steer;
      if (m.brake !== undefined) out.brake = m.brake;
      return out;
    }
    case 'act': {
      if (!isInt(m.rid, 0, ID_MAX)) return null;
      const a = parseAction(m.a);
      return a ? { t: 'act', rid: m.rid, a } : null;
    }
    case 'chat':
      if ((m.ch !== 'all' && m.ch !== 'near') || !isStr(m.text, 120, 1)) return null;
      return { t: 'chat', ch: m.ch, text: m.text };
    case 'chunks': {
      if (!Array.isArray(m.keys) || m.keys.length > 64) return null;
      const maxKey = CHUNKS_X * CHUNKS_Y;
      if (!m.keys.every((k: unknown) => isInt(k, 0, maxKey - 1))) return null;
      return { t: 'chunks', keys: m.keys };
    }
    case 'ping': return isNum(m.c, -1e15, 1e15) ? { t: 'ping', c: m.c } : null;
    // ---- Phase 4 ----
    case 'party': {
      if (!['invite', 'accept', 'decline', 'leave', 'kick'].includes(m.op)) return null;
      if (m.op !== 'leave' && !isInt(m.id, 1, 100000)) return null;
      return { t: 'party', op: m.op, ...(m.op !== 'leave' ? { id: m.id } : {}) };
    }
    case 'trade': {
      if (!['request', 'accept', 'decline', 'offer', 'confirm', 'cancel'].includes(m.op)) return null;
      if ((m.op === 'request' || m.op === 'accept' || m.op === 'decline') && !isInt(m.id, 1, 100000)) return null;
      if (m.op === 'confirm' && !isInt(m.ver, 0, ID_MAX)) return null;
      if (m.op === 'offer') {
        if (!Array.isArray(m.items) || m.items.length > 16) return null;
        if (!m.items.every((x: any) => x && typeof x === 'object' && isId(x.uid) && isQty(x.q))) return null;
        return { t: 'trade', op: 'offer', items: m.items.map((x: any) => ({ uid: x.uid, q: x.q })) };
      }
      return { t: 'trade', op: m.op, ...(isInt(m.id, 1, 100000) ? { id: m.id } : {}), ...(m.op === 'confirm' ? { ver: m.ver } : {}) };
    }
    case 'justice': {
      if (m.op === 'view') return { t: 'justice', op: 'view' };
      if (m.op === 'accept' && isInt(m.contract, 1, ID_MAX)) return { t: 'justice', op: 'accept', contract: m.contract };
      return null;
    }
    default: return null;
  }
}

/** 채팅 텍스트 정리: 제어문자 제거, 공백 정리 */
export function cleanText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(new RegExp('[\\u0000-\\u001f\\u007f\\u200b-\\u200f\\u2028\\u2029]', 'g'), ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** 테스트 전용 debug 메시지 (SK_TEST_HOOKS=1 일 때만 NetworkManager 가 호출) */
export interface DebugMsg { t: 'debug'; op: string; [k: string]: unknown }
export function parseDebug(raw: string): DebugMsg | null {
  if (raw.length > 4096) return null;
  const m = JSON.parse(raw);
  if (!m || m.t !== 'debug' || typeof m.op !== 'string' || m.op.length > 32) return null;
  return m as DebugMsg;
}
