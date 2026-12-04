// Phase 4 화면: P 파티(초대·수락·거절·탈퇴·추방, 거래 요청), 거래 창(양쪽 제안·승인), C 악명·범죄 기록·현상금, HUD 정당방위 표시.
// 원칙: 낙관적 갱신 없음 — 서버 'social'·'justice'·'socialResult' 를 받은 뒤에만 바뀐다.
import { useEffect, useState } from 'react';
import { useSel, setState, getState, serverNow } from '../store';
import { net } from '../net';
import { itemName } from '../data';
import { ItemCell } from './Inventory';
import type { ItemStack, SocialState } from '../../../shared/protocol';

const sec = (v: number) => `${Math.max(0, Math.ceil(v))}초`;
/** 서버가 보낸 남은 초를 수신 후 경과 시간만큼 줄여 표시 */
function useLeft() {
  const [, force] = useState(0);
  useEffect(() => { const iv = setInterval(() => force(x => x + 1), 250); return () => clearInterval(iv); }, []);
  const at = getState().socialAt;
  return (left: number) => left - (performance.now() - at) / 1000;
}

const panelStyle: React.CSSProperties = { position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-52%)', width: 620, maxHeight: '80vh', overflowY: 'auto', padding: 16, zIndex: 32, background: 'rgba(14,16,18,.96)' };
const H = ({ children }: { children: any }) => <div style={{ fontSize: 14, fontWeight: 800, margin: '12px 0 6px', color: '#e0c890' }}>{children}</div>;

// ------------------------------------------------------------------ HUD: 정당방위·수배 (StatusPanel 아래)
export function PvpHud() {
  const s = useSel(st => ({ social: st.social, comms: st.mapComms }));
  const left = useLeft();
  const so = s.social;
  if (!so || !so.flags.pvp) return null;
  const mine = so.rights.mine.filter(r => left(r.left) > 0), against = so.rights.against.filter(r => left(r.left) > 0);
  if (!mine.length && !against.length) return null;
  return (
    <div data-testid="pvp-hud" className="panel" style={{ position: 'absolute', left: 12, top: 300, width: 250, padding: '6px 12px', fontSize: 12, background: 'rgba(30,12,10,.85)', borderColor: '#7a2a1a' }}>
      {mine.map(r => <div key={'m' + r.id} style={{ color: '#ffb86a' }}>⚔ 정당방위: {r.name} 에게 반격 가능 {sec(left(r.left))}</div>)}
      {against.map(r => <div key={'a' + r.id} style={{ color: '#ff7a6a' }}>⚠ {r.name} 님이 나에게 반격 가능 {sec(left(r.left))}</div>)}
    </div>
  );
}

// ------------------------------------------------------------------ P: 파티 + 거래 요청
export function PartyPanel() {
  const so = useSel(st => st.social);
  const left = useLeft();
  if (!so) return <div className="panel" style={panelStyle}>파티 정보 수신 대기…</div>;
  const me = getState().you;
  const p = so.party;
  const leader = p?.leader === me;
  const send = (op: 'invite' | 'accept' | 'decline' | 'leave' | 'kick', id?: number) => net.send({ t: 'party', op, ...(id !== undefined ? { id } : {}) });
  const trade = (op: 'request' | 'accept' | 'decline', id: number) => net.send({ t: 'trade', op, id });
  return (
    <div data-testid="party-panel" className="panel" onMouseDown={e => e.stopPropagation()} style={panelStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div style={{ fontSize: 18, fontWeight: 800 }}>파티 (P)</div>
        <button className="btn" onClick={() => setState({ showParty: false })}>닫기</button>
      </div>
      {!so.flags.party && <div style={{ color: '#ff8a6a' }}>이 서버에서는 파티 기능이 꺼져 있습니다.</div>}
      <div style={{ fontSize: 12, color: '#8b8b84', marginTop: 4 }}>최대 4명 · 같은 서버(방)에서만 · 파티원끼리는 피해를 줄 수 없고 지도에 정확한 위치가 보입니다. 전투 중(최근 15초 공격·피격)에는 가입할 수 없고, 탈퇴·추방 직후 30초 동안은 서로 공격할 수 없습니다.</div>
      <H>내 파티</H>
      {p ? (
        <div>
          {p.members.map(m => (
            <div key={m.id} data-testid="party-member" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
              <span style={{ color: m.red ? '#ff4a3a' : '#7fd8ff', fontWeight: 700, minWidth: 120 }}>{m.id === p.leader ? '★ ' : ''}{m.name}{m.id === me ? ' (나)' : ''}</span>
              <span style={{ fontSize: 12, color: '#8b8b84' }}>{!m.connected ? '접속 끊김' : !m.alive ? '사망' : '생존'}</span>
              {leader && m.id !== me && <button className="btn" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => send('kick', m.id)}>추방</button>}
            </div>
          ))}
          <button className="btn danger" style={{ marginTop: 6 }} onClick={() => send('leave')}>파티 탈퇴</button>
        </div>
      ) : <div style={{ color: '#8b8b84' }}>파티 없음 — 아래 목록에서 초대하세요.</div>}
      {so.invites.length > 0 && <>
        <H>받은 파티 초대</H>
        {so.invites.filter(i => left(i.left) > 0).map(i => (
          <div key={i.from} data-testid="party-invite" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ minWidth: 160 }}>{i.name} <span style={{ color: '#8b8b84', fontSize: 12 }}>({sec(left(i.left))})</span></span>
            <button className="btn primary" style={{ padding: '2px 10px' }} onClick={() => send('accept', i.from)}>수락</button>
            <button className="btn" style={{ padding: '2px 10px' }} onClick={() => send('decline', i.from)}>거절</button>
          </div>
        ))}
      </>}
      {so.tradeReqs.length > 0 && <>
        <H>받은 거래 요청</H>
        {so.tradeReqs.filter(i => left(i.left) > 0).map(i => (
          <div key={i.from} data-testid="trade-req" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ minWidth: 160 }}>{i.name} <span style={{ color: '#8b8b84', fontSize: 12 }}>({sec(left(i.left))})</span></span>
            <button className="btn primary" style={{ padding: '2px 10px' }} onClick={() => trade('accept', i.from)}>거래 수락</button>
            <button className="btn" style={{ padding: '2px 10px' }} onClick={() => trade('decline', i.from)}>거절</button>
          </div>
        ))}
      </>}
      <H>이 서버의 생존자</H>
      <div style={{ fontSize: 12, color: '#8b8b84', marginBottom: 4 }}>거래는 가까이(3타일)·벽에 가려지지 않은 살아 있는 생존자와만 할 수 있습니다.</div>
      {so.roster.length === 0 && <div style={{ color: '#8b8b84' }}>다른 플레이어가 없습니다.</div>}
      {so.roster.map(r => (
        <div key={r.id} data-testid="roster-row" data-id={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' }}>
          <span style={{ minWidth: 160, color: r.red ? '#ff4a3a' : r.party ? '#7fd8ff' : undefined }}>{r.name}{!r.connected && <span style={{ color: '#777' }}> (끊김)</span>}</span>
          {!r.party && so.flags.party && (!p || leader) && <button className="btn" data-testid="invite-btn" style={{ padding: '2px 8px', fontSize: 12 }} disabled={!r.connected} onClick={() => send('invite', r.id)}>파티 초대</button>}
          {so.flags.trade && <button className="btn" data-testid="trade-btn" style={{ padding: '2px 8px', fontSize: 12 }} disabled={!r.near || !!so.trade} onClick={() => trade('request', r.id)}>{r.near ? '거래 요청' : '거래(멀리 있음)'}</button>}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ 거래 창 (거래 중이면 항상 표시)
export function TradePanel() {
  const s = useSel(st => ({ trade: st.social?.trade ?? null, self: st.self }));
  const left = useLeft();
  const [sel, setSel] = useState<Map<number, number>>(new Map());
  const t = s.trade;
  // 서버 제안이 바뀌면 로컬 선택을 서버 값으로 맞춘다
  useEffect(() => { if (t) setSel(new Map(t.mine.map(x => [x.uid, x.q]))); }, [t?.ver]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!t) return null;
  const inv = (s.self?.inv ?? []).filter((x): x is ItemStack => !!x);
  const toggle = (it: ItemStack, all: boolean) => {
    const n = new Map(sel);
    const cur = n.get(it.uid) ?? 0;
    if (all) { if (cur) n.delete(it.uid); else n.set(it.uid, it.q); } else n.set(it.uid, Math.min(it.q, cur + 1));
    setSel(n);
  };
  const sendOffer = () => net.send({ t: 'trade', op: 'offer', items: [...sel].map(([uid, q]) => ({ uid, q })) });
  const dirty = t.mine.length !== sel.size || t.mine.some(x => sel.get(x.uid) !== x.q);
  return (
    <div data-testid="trade-panel" className="panel" onMouseDown={e => e.stopPropagation()} style={{ ...panelStyle, top: '45%', width: 660, zIndex: 33 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div style={{ fontSize: 18, fontWeight: 800 }}>거래 — {t.other.name}</div>
        <span style={{ fontSize: 12, color: '#8b8b84' }}>제안 버전 {t.ver} · 남은 시간 {sec(left(t.left))}</span>
      </div>
      <div style={{ fontSize: 12, color: '#8b8b84', margin: '4px 0 8px' }}>내 가방 칸 클릭: 한 칸 전부 올리기/내리기 · 우클릭: 1개씩. 제안을 바꾸면 양쪽 승인이 초기화됩니다. 두 사람이 같은 제안에 승인하면 한 번에 교환됩니다.</div>
      <div style={{ display: 'flex', gap: 16 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700 }}>내 제안 {t.myOk && <span className="tag ok">승인함</span>}</div>
          <div data-testid="trade-mine" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, minHeight: 52, marginTop: 4 }}>
            {t.mine.map(x => <ItemCell key={x.uid} it={x} size={44} hint={itemName(x.id)} />)}
            {!t.mine.length && <span style={{ color: '#777', fontSize: 12 }}>(없음)</span>}
          </div>
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700 }}>{t.other.name}의 제안 {t.theirOk && <span className="tag ok">승인함</span>}</div>
          <div data-testid="trade-theirs" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, minHeight: 52, marginTop: 4 }}>
            {t.theirs.map(x => <ItemCell key={x.uid} it={x} size={44} hint={itemName(x.id)} />)}
            {!t.theirs.length && <span style={{ color: '#777', fontSize: 12 }}>(없음)</span>}
          </div>
        </div>
      </div>
      <div style={{ fontWeight: 700, marginTop: 10 }}>내 가방</div>
      <div data-testid="trade-inv" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
        {inv.map(it => <ItemCell key={it.uid} it={sel.get(it.uid) ? { ...it, q: sel.get(it.uid)! } : it} size={44} selected={!!sel.get(it.uid)} onClick={() => toggle(it, true)} onContext={() => toggle(it, false)} />)}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button className="btn" data-testid="trade-offer" disabled={!dirty} onClick={sendOffer}>제안 올리기</button>
        <button className="btn primary" data-testid="trade-confirm" disabled={dirty || t.myOk} onClick={() => net.send({ t: 'trade', op: 'confirm', ver: t.ver })}>승인 (버전 {t.ver})</button>
        <button className="btn danger" data-testid="trade-cancel" onClick={() => net.send({ t: 'trade', op: 'cancel' })}>거래 취소</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ C: 악명·범죄 기록·현상금
const KIND: Record<string, string> = { illegal_hit: '불법 유효타', illegal_kill: '불법 살해', npc_collision: '우호 NPC 충돌' };
const STATUS: Record<string, string> = { open: '진행 중', paid: '지급 완료', expired: '만료', cancelled: '취소' };
const REASON: Record<string, string> = { death: '대상 사망(다른 원인)', expired: '만료', bounty_kill: '현상금 처치', server_restart: '서버 재시작', '방이 종료되었습니다': '방 종료' };

export function JusticePanel() {
  const j = useSel(st => st.justice);
  useEffect(() => { const iv = setInterval(() => net.send({ t: 'justice', op: 'view' }), 2000); return () => clearInterval(iv); }, []);
  if (!j) return <div className="panel" style={panelStyle}>범죄 기록 수신 대기…</div>;
  const now = serverNow();
  return (
    <div data-testid="justice-panel" className="panel" onMouseDown={e => e.stopPropagation()} style={panelStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div style={{ fontSize: 18, fontWeight: 800 }}>악명·범죄 기록·현상금 (C)</div>
        <button className="btn" onClick={() => setState({ showJustice: false })}>닫기</button>
      </div>
      {!j.enabled && <div style={{ color: '#ff8a6a' }}>이 서버에서는 악명·현상금 기능이 꺼져 있습니다.</div>}
      <H>나</H>
      <div data-testid="justice-me">
        악명: {j.me.notorious ? <b style={{ color: '#ff4a3a' }}>영구 악명 (빨간 닉네임)</b> : <span style={{ color: '#9cc8ff' }}>없음</span>}
        {j.me.wanted && <b style={{ color: '#ff7a3a' }}> · 현재 수배 중</b>}
        <div style={{ fontSize: 13, color: '#c9c5b6' }}>불법 살해 {j.me.illegalKills} · 불법 유효타 {j.me.illegalHits} · 우호 NPC 충돌 {j.me.npcCollisions} · 현상금 포인트 {j.me.points}</div>
        <div style={{ fontSize: 12, color: '#8b8b84' }}>영구 악명은 계정에 남습니다 — 수배 종료·사망·재출생·이름 변경·다음 판·서버 재시작 후에도 유지됩니다.</div>
      </div>
      {j.me.crimes.length > 0 && <div style={{ marginTop: 6, fontSize: 12 }}>
        {j.me.crimes.map((c, i) => <div key={i} data-testid="crime-row">{new Date(c.at).toLocaleTimeString()} · <b style={{ color: c.kind === 'illegal_kill' ? '#ff4a3a' : '#e0a060' }}>{KIND[c.kind]}</b>{c.victim ? ` · 피해자 ${c.victim}` : ''}{c.place ? ` · ${c.place}` : ''}</div>)}
      </div>}
      {j.me.payouts.length > 0 && <div style={{ marginTop: 6, fontSize: 12, color: '#9fe09f' }}>
        {j.me.payouts.map((p, i) => <div key={i}>현상금 지급 #{p.contractId} · {p.target} · {p.amount}</div>)}
      </div>}
      <H>공개 수배 (서버 발행 현상금 계약)</H>
      {j.comms && <div style={{ color: '#ff8a6a', fontSize: 12 }}>통신망 마비 — 수배자 위치 정보가 끊겼습니다.</div>}
      {j.wanted.length === 0 && <div style={{ color: '#8b8b84' }}>현재 수배자가 없습니다.</div>}
      {j.wanted.map(w => (
        <div key={w.contractId} data-testid="wanted-row" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '3px 0', borderBottom: '1px solid #2a2d30' }}>
          <span style={{ minWidth: 110, color: '#ff4a3a', fontWeight: 700 }}>{w.name}</span>
          <span style={{ fontSize: 12, minWidth: 190, color: '#c9c5b6' }}>{w.city ?? '위치 미상'}{w.wz ? ` · 최근 확인 ${Math.max(0, Math.round(now - w.wz.at))}초 전` : ''}</span>
          <span style={{ fontSize: 12 }}>현상금 {w.reward} · 남은 {sec(w.left)}</span>
          {w.mine ? <span className="tag warn">나</span> : w.accepted ? <span className="tag ok">수락함</span> : <button className="btn primary" data-testid="accept-contract" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => net.send({ t: 'justice', op: 'accept', contract: w.contractId })}>계약 수락</button>}
        </div>
      ))}
      {j.contracts.length > 0 && <>
        <H>내 계약 상태</H>
        {j.contracts.map(c => <div key={c.contractId} data-testid="contract-row" style={{ fontSize: 13 }}>#{c.contractId} · 대상 {c.target} · {STATUS[c.status]}{c.reason ? ` (${REASON[c.reason] ?? c.reason})` : ''} · {c.reward}</div>)}
      </>}
      <H>규칙</H>
      <table style={{ fontSize: 12, borderCollapse: 'collapse', width: '100%' }}>
        <tbody>
          {[
            ['출생 보호(120초)·같은 파티·파티 탈퇴 직후 30초', '공격 차단 — 피해·범죄·현상금 없음'],
            ['먼저 공격받음', '45초 동안 그 가해자에게만 정당방위 반격(합법). 가해자의 추가 공격만 연장'],
            ['수락한 현상금 계약', '대상에게 합법 공격, 처치 시 계약당 1회 지급'],
            ['그 외 피해', '불법 유효타 — 범죄 기록'],
            ['첫 불법 살해', '계정 영구 악명(빨간 닉네임) + 수배 10분 + 현상금 계약'],
            ['재난·NPC·환경·자해 사망', '플레이어 처치 아님 — 범죄·현상금 없음'],
          ].map(([a, b]) => <tr key={a}><td style={{ padding: '2px 6px', color: '#e0c890', borderBottom: '1px solid #2a2d30' }}>{a}</td><td style={{ padding: '2px 6px', borderBottom: '1px solid #2a2d30' }}>{b}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}

export type { SocialState };
