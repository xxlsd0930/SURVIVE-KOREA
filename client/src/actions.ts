// 행동 의도 전송 (act/actResult) + Phase 2 서버 상태 수신 (self/box/fx/death)
// 원칙: 낙관적 갱신 금지 — UI는 서버의 self/box/actResult 를 받은 뒤에만 바뀐다.
import type { Action, S2C, BoxRef } from '../../shared/protocol';
import { net } from './net';
import { setState, getState, toast } from './store';
import { sfx } from './sfx';
import { data, SPECIAL_LINES, itemName } from './data';

let rid = 1;
const waiting = new Map<number, { resolve: (r: { ok: boolean; msg?: string }) => void; at: number; quiet: boolean }>();

/** 행동 전송. 서버 결과(actResult)로 resolve. 실패 메시지는 기본적으로 토스트로 표시 */
export function act(a: Action, opts: { quiet?: boolean } = {}): Promise<{ ok: boolean; msg?: string }> {
  const id = rid++;
  net.send({ t: 'act', rid: id, a });
  return new Promise(resolve => {
    waiting.set(id, { resolve, at: performance.now(), quiet: !!opts.quiet });
  });
}
setInterval(() => {
  const now = performance.now();
  for (const [id, w] of waiting) if (now - w.at > 5000) { waiting.delete(id); w.resolve({ ok: false, msg: '서버 응답 없음' }); }
}, 1000);

export const boxKey = (b: BoxRef) => `${b.t}:${b.id}`;

// ---------------- 수신 ----------------
net.on('actResult', (m: Extract<S2C, { t: 'actResult' }>) => {
  const w = waiting.get(m.rid);
  waiting.delete(m.rid);
  if (!m.ok && m.msg && !w?.quiet) { toast(m.msg); sfx.play('error'); }
  w?.resolve({ ok: m.ok, msg: m.msg });
});

net.on('self', (m: Extract<S2C, { t: 'self' }>) => {
  const prev = getState().self;
  const patch: any = { self: m.s, alive: m.s.alive };
  // 레벨업 감지 (서버 fx 가 없을 때의 보조 효과음)
  if (prev && m.s.skills) {
    for (const k of Object.keys(m.s.skills) as (keyof typeof m.s.skills)[]) {
      if (prev.skills?.[k] && m.s.skills[k].lv > prev.skills[k].lv) { sfx.play('levelup'); break; }
    }
  }
  if (m.s.alive && getState().death) { patch.death = null; patch.respawnPicking = false; }
  if (!m.s.alive && m.s.death && m.s.respawnAt != null && !getState().death) patch.death = { info: m.s.death, respawnAt: m.s.respawnAt };
  if (!m.s.vehicle && getState().vehMenu != null && !getState().box) patch.vehMenu = null;
  setState(patch);
});

net.on('box', (m: Extract<S2C, { t: 'box' }>) => {
  const was = getState().box;
  if (!was || boxKey(was.box) !== boxKey(m.v.box)) sfx.play(m.v.box.t === 'v' ? 'trunk' : 'open');
  setState({ box: m.v, invOpen: true });
});
net.on('boxClosed', (m: Extract<S2C, { t: 'boxClosed' }>) => {
  if (getState().box && m.reason) toast(m.reason);
  setState({ box: null });
});

net.on('death', (m: Extract<S2C, { t: 'death' }>) => {
  sfx.play('death');
  setState({ death: { info: m.info, respawnAt: m.respawnAt }, alive: false, box: null, invOpen: false, craftOpen: false, vehMenu: null });
});

// fx: 효과음 + 엔진 시각 효과 (엔진이 별도로 구독). 특산품 문구는 토스트로도.
net.on('fx', (m: Extract<S2C, { t: 'fx' }>) => {
  const meId = getState().you;
  const mine = m.id === undefined || m.id === meId;
  switch (m.kind) {
    case 'special': {
      const line = m.text || (m.item ? SPECIAL_LINES[m.item] : '') || '';
      if (mine) { sfx.play('special'); if (line) toast(`${m.item ? itemName(m.item) + ' — ' : ''}${line}`); }
      break;
    }
    case 'levelup': if (mine) { sfx.play('levelup'); if (m.text) toast(m.text); } break;
    case 'craft': if (mine) { sfx.play('craft'); if (m.text) toast(m.text); } break;
    case 'death': sfx.play('death'); break;
    default: sfx.play(m.kind, mine ? 1 : 0.45);
  }
});

/** 아이템 효과음 종류 추정 */
export function useSoundFor(id: string) {
  const d = data.items[id];
  if (!d) return;
  if (d.cat === 'drink') sfx.play('drink'); else if (d.cat === 'food' || d.cat === 'special') sfx.play('eat'); else if (d.cat === 'med') sfx.play('heal');
}

export function closeBox() {
  if (getState().box) act({ k: 'closeBox' }, { quiet: true });
  setState({ box: null });
}
