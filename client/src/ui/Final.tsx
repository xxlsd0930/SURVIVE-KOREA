// Phase 5 화면: 접속 안내(오프닝 뉴스 "아포칼립스 출몰" → 경고 → 최종 목표 안내), J 목표 안내, 목표 추적기, 보스 HUD, 엔딩 연출, 결과 화면.
// 모든 시간·상태는 서버 값(serverNow, 'final', 'outcome')만 쓴다. 문구는 data/story.json (게임 내 가상 뉴스·경보).
import { useEffect, useRef, useState } from 'react';
import { useSel, setState, getState, serverNow } from '../store';
import { data } from '../data';
import { markIntroSeen, leaveRoom } from '../session';
import type { MatchResult, FinalState } from '../../../shared/protocol';

const fmt = (sec: number) => { const s = Math.max(0, Math.floor(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const PHASE_NAME: Record<number, string> = { 1: '1단계 · 방어막', 2: '2단계 · 감염체의 습격', 3: '3단계 · 재앙의 폭주' };
const STAGE_NAME: Record<string, string> = {
  SURVIVAL: '생존·이동', FINAL_ACTIVE: '최종 전투', BOSS_DEFEATED: '보스 처치', NORMALIZATION_READY: '정상화 대기', VICTORY: '승리', DEFEAT: '패배', RESULTS: '결과',
};
const modal: React.CSSProperties = { position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-50%)', zIndex: 45, background: 'rgba(12,13,15,.97)', boxShadow: '0 8px 40px rgba(0,0,0,.7)' };

/** 1초 갱신 (남은 시간 표시) */
function useTick(ms = 500) { const [, f] = useState(0); useEffect(() => { const iv = setInterval(() => f(x => x + 1), ms); return () => clearInterval(iv); }, [ms]); }

// ------------------------------------------------------------------ 접속 안내
export function IntroOverlay() {
  const s = useSel(st => ({ intro: st.intro, mode: st.finalInfo?.mode, bossAt: st.finalInfo?.bossAt ?? 1020 }));
  const story = data.story;
  // 닫히면(끝까지 보거나 건너뛰면) 이 세션에서는 다시 띄우지 않는다
  useEffect(() => () => markIntroSeen(), []);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const st = getState().intro;
      if (!st) return;
      if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); e.stopImmediatePropagation(); next(); }
      else if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); setState({ intro: null }); }
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, []);
  if (!s.intro || !story) return null;
  const next = () => { const i = getState().intro; setState({ intro: i === 'news' ? 'warn' : i === 'warn' ? 'brief' : null }); };
  const skip = () => setState({ intro: null });
  const step = s.intro === 'news' ? 1 : s.intro === 'warn' ? 2 : 3;
  return (
    <div data-testid="intro" onMouseDown={e => e.stopPropagation()} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,.6)', zIndex: 48 }}>
      <div className="panel" style={{ ...modal, width: 620, padding: 0, borderColor: s.intro === 'news' ? '#a8321e' : s.intro === 'warn' ? '#c0801e' : '#3a6a9a' }}>
        {s.intro === 'news' && <NewsCard />}
        {s.intro === 'warn' && <WarnCard />}
        {s.intro === 'brief' && <BriefBody mode={s.mode} bossAt={s.bossAt} />}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 18px', borderTop: '1px solid #2a2a2a' }}>
          <span style={{ fontSize: 12, color: '#8b8b84' }}>{step} / 3 · Enter 다음 · Esc 건너뛰기 · 나중에 J 로 다시 보기</span>
          <span style={{ display: 'flex', gap: 8 }}>
            <button className="btn" data-testid="intro-skip" onClick={skip}>건너뛰기</button>
            <button className="btn primary" data-testid="intro-next" onClick={next}>{step < 3 ? '다음' : '생존 시작'}</button>
          </span>
        </div>
      </div>
    </div>
  );
}

function NewsCard() {
  const o = data.story!.opening;
  return (
    <div data-testid="intro-news" style={{ padding: '18px 22px' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
        <span style={{ background: '#a8321e', color: '#fff', fontWeight: 800, fontSize: 12, padding: '2px 8px' }}>속보</span>
        <span style={{ fontSize: 12, color: '#c8a080' }}>{o.tag} · 가상 뉴스</span>
      </div>
      <div style={{ fontSize: 34, fontWeight: 900, color: '#ff5a3a', letterSpacing: 1, margin: '6px 0 10px' }}>{o.headline}</div>
      {o.body.map((l, i) => <p key={i} style={{ margin: '6px 0', lineHeight: 1.6, color: '#e9e4d2' }}>{l}</p>)}
      <div style={{ marginTop: 10, fontSize: 11, color: '#6b6b64' }}>※ 게임 속 가상의 뉴스입니다. 실제 언론사·기관과 무관합니다.</div>
    </div>
  );
}
function WarnCard() {
  const w = data.story!.warnings;
  return (
    <div data-testid="intro-warn" style={{ padding: '18px 22px' }}>
      <div style={{ fontSize: 13, color: '#e8a83a', fontWeight: 800, marginBottom: 8 }}>⚠ {w.tag}</div>
      <div style={{ fontSize: 22, fontWeight: 900, color: '#f0c060', marginBottom: 10 }}>감염자를 조심하십시오</div>
      <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.75 }}>{w.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </div>
  );
}
function BriefBody({ mode, bossAt }: { mode?: string; bossAt: number }) {
  const b = data.story!.briefing;
  const bossMin = Math.round(bossAt / 60);
  return (
    <div data-testid="intro-brief" style={{ padding: '18px 22px' }}>
      <div style={{ fontSize: 24, fontWeight: 900, color: '#9cc8ff', marginBottom: 6 }}>{b.title}</div>
      <p style={{ margin: '0 0 12px', lineHeight: 1.6, fontWeight: 700 }}>{b.summary}</p>
      <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.6 }}>
        {b.steps.map(s => <li key={s.id} style={{ marginBottom: 4 }}><b style={{ color: '#e8c860' }}>{s.title}</b> — {s.text.replace('{bossMin}', String(bossMin))}</li>)}
      </ol>
      {mode === 'practice' && <div style={{ marginTop: 8, color: '#9fe09f', fontSize: 13 }}>{b.practiceNote}</div>}
      {mode === 'small' && <div style={{ marginTop: 8, color: '#9fe09f', fontSize: 13 }}>{b.smallNote}</div>}
      <div style={{ marginTop: 10, fontSize: 13, color: '#e0a080' }}>{b.cautions.map((c, i) => <div key={i}>· {c}</div>)}</div>
      <div style={{ marginTop: 10, fontSize: 12, color: '#8b8b84' }}>{b.controls}</div>
    </div>
  );
}

/** J — 최종 목표 안내 다시 보기 (이동은 막지 않음) */
export function BriefPanel() {
  const s = useSel(st => ({ show: st.showBrief, mode: st.finalInfo?.mode, bossAt: st.finalInfo?.bossAt ?? 1020 }));
  if (!s.show || !data.story) return null;
  return (
    <div data-testid="brief" className="panel" onMouseDown={e => e.stopPropagation()} style={{ ...modal, width: 600, padding: 0, zIndex: 33, borderColor: '#3a6a9a' }}>
      <BriefBody mode={s.mode} bossAt={s.bossAt} />
      <div style={{ textAlign: 'right', padding: '8px 18px', borderTop: '1px solid #2a2a2a' }}><button className="btn" onClick={() => setState({ showBrief: false })}>닫기 (J)</button></div>
    </div>
  );
}

// ------------------------------------------------------------------ 목표 추적기
function objective(fs: FinalState | null, now: number, bossAt: number, sessLeft: number): { step: number; title: string; detail: string; urgent: boolean } {
  const st = fs?.stage ?? 'SURVIVAL';
  if (st === 'SURVIVAL') {
    const left = bossAt - now;
    return left > 180
      ? { step: 1, title: '생존·파밍 → 성장·이동 준비', detail: `재앙의 근원 출현까지 ${fmt(left)} — 그 전에 서울로 이동하세요`, urgent: false }
      : { step: 3, title: '서울 집결', detail: `재앙의 근원 출현까지 ${fmt(left)} — 서울 중앙 재난 통제센터로`, urgent: left < 60 };
  }
  if (st === 'FINAL_ACTIVE') {
    const b = fs!.boss;
    const how = !b ? '' : b.phase === 1 ? (b.shield === 'weak' ? `방어막 약화 ${Math.ceil(b.weakLeft)}초 — 지금 공격!` : '제어 장치 A·B 를 서로 다른 두 사람이 함께 조작 → 방어막 약화') : b.suppressLeft > 0 ? `공격 억제 ${Math.ceil(b.suppressLeft)}초` : '공격 + 제어 장치로 공격·소환 억제';
    return { step: 4, title: '재앙의 근원 처치', detail: how, urgent: true };
  }
  if (st === 'BOSS_DEFEATED') return { step: 5, title: '정상화 장치 가동 준비 중', detail: '잠시 후 정상화 버튼이 활성화됩니다', urgent: true };
  if (st === 'NORMALIZATION_READY') return { step: 5, title: '세상 정상화 버튼 작동', detail: `통제센터 중앙 붉은 버튼 — 제한시간 ${fmt(sessLeft)}`, urgent: true };
  return { step: 5, title: st === 'VICTORY' ? '대한민국 정상화 성공' : st === 'DEFEAT' ? '정상화 실패' : '결과', detail: '', urgent: false };
}

export function ObjectiveTracker() {
  useTick(500);
  const s = useSel(st => ({ fi: st.finalInfo, fs: st.final, sessLeft: st.hud.sessLeft, x: st.hud.x, y: st.hud.y, place: st.hud.place }));
  if (!s.fi || !data.story) return null;
  const now = serverNow();
  const o = objective(s.fs, now, s.fi.bossAt, s.sessLeft);
  const steps = data.story.briefing.steps;
  const dist = Math.hypot(s.fi.cx - s.x, s.fi.cy - s.y);
  const inZone = s.x >= s.fi.zone[0] && s.x < s.fi.zone[2] && s.y >= s.fi.zone[1] && s.y < s.fi.zone[3];
  return (
    <div data-testid="objective" className="panel" style={{ position: 'absolute', right: 12, top: 300, width: 220, padding: '8px 12px', fontSize: 12, background: 'rgba(14,16,18,.85)', borderColor: o.urgent ? '#8a2a1a' : '#3a4a5a' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}><b style={{ color: '#9cc8ff' }}>최종 목표</b><span style={{ color: '#8b8b84' }}>J 안내</span></div>
      <div style={{ display: 'flex', gap: 3, margin: '5px 0' }}>
        {steps.map((st, i) => <div key={st.id} title={st.title} style={{ flex: 1, height: 4, background: i + 1 < o.step ? '#5a8a5a' : i + 1 === o.step ? '#e8c860' : '#333' }} />)}
      </div>
      <div data-testid="objective-title" style={{ fontWeight: 800, fontSize: 13, color: o.urgent ? '#ff8a6a' : '#e9e4d2' }}>{o.title}</div>
      {o.detail && <div style={{ color: '#c8c2b0', marginTop: 2 }}>{o.detail}</div>}
      <div style={{ color: '#8b8b84', marginTop: 4 }}>{inZone ? (s.fs?.truce ? '▣ 휴전 구역 안 — PvP 차단' : '통제센터 단지 안') : `통제센터까지 약 ${(dist * 0.19).toFixed(1)}km`}</div>
    </div>
  );
}

// ------------------------------------------------------------------ 보스 HUD
export function BossHud() {
  const s = useSel(st => ({ fs: st.final, x: st.hud.x, y: st.hud.y, fi: st.finalInfo }));
  const fs = s.fs, fi = s.fi;
  if (!fs || !fi || fs.stage === 'SURVIVAL') return null;
  const near = Math.hypot(fi.cx - s.x, fi.cy - s.y) < 120;
  if (!near && fs.stage !== 'NORMALIZATION_READY') return null;
  const b = fs.boss;
  return (
    <div data-testid="boss-hud" style={{ position: 'absolute', left: '50%', top: 64, transform: 'translateX(-50%)', width: 520, zIndex: 20, pointerEvents: 'none', textAlign: 'center' }}>
      {b && !b.dead && fs.stage === 'FINAL_ACTIVE' && (
        <div className="panel" style={{ padding: '6px 12px', background: 'rgba(20,6,8,.88)', borderColor: '#7a1a1a' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
            <b style={{ color: '#ff6a5a' }}>재앙의 근원: 제로</b>
            <span data-testid="boss-phase" style={{ color: b.phase === 3 ? '#ff8a3a' : b.phase === 2 ? '#9fe07f' : '#9cc8ff' }}>{PHASE_NAME[b.phase]}{b.invuln ? ' · 무적' : ''}</span>
          </div>
          <div style={{ position: 'relative', height: 14, background: '#2a0a0a', border: '1px solid #5a1a1a', marginTop: 4 }}>
            <div data-testid="boss-hp" style={{ position: 'absolute', inset: 0, width: `${(100 * b.hp) / b.max}%`, background: b.phase === 3 ? '#e0401a' : '#b02a2a' }} />
            {[0.7, 0.3].map(p => <div key={p} style={{ position: 'absolute', left: `${p * 100}%`, top: 0, bottom: 0, width: 2, background: '#000' }} />)}
            <span style={{ position: 'absolute', inset: 0, fontSize: 11, lineHeight: '14px', color: '#fff' }}>{b.hp} / {b.max}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 14, fontSize: 12, marginTop: 4 }}>
            <span data-testid="boss-shield">{b.phase === 1 ? (b.shield === 'weak' ? <b style={{ color: '#ffd84a' }}>◇ 방어막 약화 {Math.ceil(b.weakLeft)}초</b> : <span style={{ color: '#6fbfff' }}>◆ 방어막 — 피해 무효</span>) : b.suppressLeft > 0 ? <b style={{ color: '#9fe09f' }}>억제 {Math.ceil(b.suppressLeft)}초</b> : <span style={{ color: '#c88' }}>방어막 파괴</span>}</span>
            {fs.devices.map(d => (
              <span key={d.id} data-testid={`dev-${d.id}`} style={{ color: d.state === 'holding' ? '#ffd84a' : d.state === 'armed' ? '#6fe06f' : d.state === 'cooldown' ? '#8a8a8a' : '#5ac8ff' }}>
                장치 {d.id}: {d.state === 'holding' ? `${d.holder} ${Math.round(d.progress * 100)}%` : d.state === 'armed' ? `준비 ${Math.ceil(d.left)}초` : d.state === 'cooldown' ? `재충전 ${Math.ceil(d.left)}초` : d.state === 'locked' ? '잠김' : '대기'}
              </span>
            ))}
            {fs.summons > 0 && <span style={{ color: '#b070ff' }}>소환체 {fs.summons}</span>}
            <span style={{ color: '#8b8b84' }}>참가 {fs.participants}</span>
          </div>
        </div>
      )}
      {(fs.stage === 'BOSS_DEFEATED' || fs.stage === 'NORMALIZATION_READY') && (
        <div data-testid="button-hud" className="panel" style={{ padding: '8px 12px', background: 'rgba(30,10,8,.9)', borderColor: '#c0301a' }}>
          <div style={{ fontWeight: 900, color: '#ff6a4a', fontSize: 16 }}>{fs.stage === 'BOSS_DEFEATED' ? '재앙의 근원 제압 — 정상화 장치 가동 준비 중' : '세상 정상화 버튼을 작동하십시오'}</div>
          <div style={{ fontSize: 12, color: '#e0c0a0' }}>
            {fs.button.state === 'ACTIVATING' ? fs.button.holders.map(h => `${h.name} ${Math.round(h.progress * 100)}%`).join(' · ') : `통제센터 중앙 붉은 버튼 · E 를 ${fi.buttonHold}초 유지 (움직이면 취소)`}
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 엔딩 연출 + 결과
const ENDING_SEC = 7;
export function EndingOverlay() {
  const s = useSel(st => ({ r: st.outcome, done: st.endingDone, inGame: st.inGame }));
  // 연출 시작 = 결과를 처음 받은 순간 (재접속으로 같은 결과를 다시 받아도 그대로)
  const t0 = useRef<{ sid: string; at: number } | null>(null);
  if (s.r && t0.current?.sid !== s.r.sessionId) t0.current = { sid: s.r.sessionId, at: performance.now() };
  const [, f] = useState(0);
  useEffect(() => {
    if (!s.r || s.done) return;
    const iv = setInterval(() => f(x => x + 1), 100);
    const end = setTimeout(() => setState({ endingDone: true }), ENDING_SEC * 1000 - (performance.now() - (t0.current?.at ?? performance.now())));
    return () => { clearInterval(iv); clearTimeout(end); };
  }, [s.r, s.done]);
  useEffect(() => {
    if (!s.r || s.done) return;
    const on = (e: KeyboardEvent) => { if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); e.stopImmediatePropagation(); setState({ endingDone: true }); } };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [s.r, s.done]);
  if (!s.r) return null;
  if (s.done) return <div onMouseDown={e => e.stopPropagation()} style={{ position: 'absolute', inset: 0, zIndex: 46, background: 'rgba(0,0,0,.7)', overflowY: 'auto' }}><ResultsView r={s.r} /></div>;
  const el = (performance.now() - (t0.current?.at ?? performance.now())) / 1000;
  const win = s.r.outcome === 'victory';
  const p = Math.min(1, el / ENDING_SEC);
  const lines = win
    ? ['정상화 장치가 가동됩니다…', '전국의 재난 신호가 하나씩 사라집니다.', '감염자들이 쓰러지고, 하늘이 맑아집니다.', '대한민국이 다시 숨을 쉽니다.']
    : ['제한시간이 끝났습니다.', '정상화 장치는 끝내 작동하지 않았습니다.', '재앙은 계속됩니다…'];
  const shown = lines.slice(0, Math.min(lines.length, 1 + Math.floor(el / 1.4)));
  return (
    <div data-testid="ending" onMouseDown={e => { e.stopPropagation(); setState({ endingDone: true }); }} style={{
      position: 'absolute', inset: 0, zIndex: 46, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
      background: win ? `radial-gradient(ellipse at center, rgba(255,240,200,${0.15 + 0.5 * p}), rgba(20,30,40,${0.5 + 0.4 * p}))` : `radial-gradient(ellipse at center, rgba(60,0,0,${0.3 + 0.4 * p}), rgba(0,0,0,${0.6 + 0.35 * p}))`,
    }}>
      <div style={{ fontSize: 46, fontWeight: 900, color: win ? '#ffe8a0' : '#ff5a4a', textShadow: '0 2px 12px rgba(0,0,0,.8)', opacity: Math.min(1, el * 1.5) }}>
        {win ? '대한민국을 구했습니다' : '정상화 실패'}
      </div>
      <div style={{ fontSize: 16, color: '#e9e4d2', marginTop: 8 }}>{s.r.reason}</div>
      <div style={{ marginTop: 22, minHeight: 110, textAlign: 'center', lineHeight: 1.9, color: win ? '#fff6dc' : '#e0b0a8' }}>{shown.map((l, i) => <div key={i}>{l}</div>)}</div>
      <div style={{ marginTop: 18, fontSize: 12, color: '#bbb' }}>클릭 또는 Esc — 건너뛰기</div>
    </div>
  );
}

const SAVE_TEXT: Record<MatchResult['saved'], string> = { ok: '결과 저장됨', dup: '이미 저장된 세션 (중복 저장 없음)', failed: '결과 저장 실패', skipped: '저장소 없음 — 기록되지 않음', pending: '저장 중…' };

export function ResultsView({ r }: { r: MatchResult }) {
  const story = data.story;
  const meId = r.me?.id ?? getState().you;
  const me = r.players.find(p => p.id === meId);
  const win = r.outcome === 'victory';
  const sorted = [...r.players].sort((a, b) => b.score - a.score || a.id - b.id);
  const scroll = useRef<HTMLDivElement>(null);
  return (
    <div data-testid="results" ref={scroll} className="panel" style={{ width: 860, maxWidth: '96vw', margin: '30px auto', padding: 22, background: 'rgba(12,13,15,.98)', borderColor: win ? '#8a7a3a' : '#7a2a2a' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div data-testid="results-title" style={{ fontSize: 30, fontWeight: 900, color: win ? '#ffd86a' : '#ff5a4a' }}>{win ? '공동 승리 — 대한민국 정상화' : '패배 — 정상화 실패'}</div>
        <div style={{ display: 'flex', gap: 6 }}>
          {r.practice && <span className="tag warn">연습 모드 — 전적·업적 미반영</span>}
          {r.test && !r.practice && <span className="tag warn" data-testid="results-test">개발 테스트 — 전적·업적 미반영</span>}
          <span className="tag">{r.mode === 'small' ? '소규모' : r.mode === 'practice' ? '연습' : '일반'}</span>
        </div>
      </div>
      <div style={{ color: '#c8c2b0', margin: '4px 0 12px' }}>{r.reason}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, fontSize: 13, marginBottom: 12 }}>
        <Stat k="진행 시간" v={fmt(r.durationSec)} /><Stat k="참가 / 생존" v={`${r.participants} / ${r.survivors}`} />
        <Stat k="재앙의 근원" v={r.bossDefeated ? '처치' : r.bossHpPct != null ? `체력 ${r.bossHpPct}% 남음` : '출현 전'} /><Stat k="정상화 버튼" v={r.buttonBy ?? '—'} />
        <Stat k="발생 재난" v={`${r.disasters}건`} /><Stat k="처치한 감염체·적" v={`${r.npcKills}`} />
        <Stat k="내 결과" v={me ? (me.winner ? '승리 대상' : me.alive ? '생존 (승리 대상 아님)' : '사망') : '—'} />
        <Stat k="기록" v={<span data-testid="results-saved" style={{ color: r.saved === 'failed' ? '#ff6a5a' : r.saved === 'ok' || r.saved === 'dup' ? '#9fe09f' : '#c8c2b0' }}>{SAVE_TEXT[r.saved]}</span>} />
      </div>
      {r.saveMsg && <div style={{ fontSize: 12, color: r.saved === 'failed' ? '#ff8a7a' : '#8b8b84', marginBottom: 8 }}>{r.saveMsg}</div>}

      <div style={{ fontWeight: 800, margin: '6px 0' }}>시상</div>
      {r.awards.length ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginBottom: 12 }}>
          {r.awards.map(a => (
            <div key={a.id} data-testid={`award-${a.id}`} title={story?.awards[a.id] ?? ''} style={{ border: `1px solid ${a.id === 'enemy' ? '#7a2a2a' : '#5a4a2a'}`, padding: '6px 8px', background: a.id === 'enemy' ? 'rgba(60,10,10,.5)' : 'rgba(40,32,12,.5)' }}>
              <div style={{ fontWeight: 800, color: a.id === 'enemy' ? '#ff8a7a' : '#ffd86a' }}>{a.title}</div>
              <div>{a.name} <span style={{ color: '#8b8b84', fontSize: 12 }}>· {a.value}</span></div>
            </div>
          ))}
        </div>
      ) : <div style={{ color: '#8b8b84', marginBottom: 12 }}>이번 세션에는 시상할 기록이 없습니다.</div>}

      <div style={{ fontWeight: 800, margin: '6px 0' }}>생존자 기여도</div>
      <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse', marginBottom: 12 }}>
        <thead><tr style={{ color: '#8b8b84', textAlign: 'right' }}>
          <th style={{ textAlign: 'left' }}>생존자</th><th>결과</th><th>점수</th><th>보스 피해</th><th>소환체</th><th>장치</th><th>치료</th><th>이동</th><th>지역</th><th>생존</th><th>사망</th>
        </tr></thead>
        <tbody>{sorted.map(p => (
          <tr key={p.id} style={{ textAlign: 'right', background: p.id === meId ? 'rgba(80,120,180,.15)' : undefined, borderTop: '1px solid #222' }}>
            <td style={{ textAlign: 'left', color: p.red ? '#ff4a3a' : '#e9e4d2' }}>{p.name}{p.contrib.button ? ' ★' : ''}</td>
            <td style={{ color: p.winner ? '#9fe09f' : '#c88' }}>{p.winner ? '승리' : p.alive ? '생존' : '사망'}</td>
            <td><b>{p.score}</b></td><td>{p.contrib.bossDmg}</td><td>{p.contrib.summonKills}</td><td>{p.contrib.deviceOps}</td><td>{p.contrib.heal + p.contrib.cure}</td>
            <td>{p.contrib.km}km</td><td>{p.contrib.regions}</td><td>{fmt(p.contrib.survivalSec)}</td><td>{p.contrib.deaths}</td>
          </tr>
        ))}</tbody>
      </table>

      {me && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, fontSize: 13 }}>
          <div>
            <div style={{ fontWeight: 800, marginBottom: 4 }}>새 업적</div>
            {me.achievements.length ? me.achievements.map(a => <div key={a} data-testid={`ach-${a}`}>🏅 <b>{story?.achievements[a]?.name ?? a}</b> <span style={{ color: '#8b8b84' }}>— {story?.achievements[a]?.desc ?? ''}</span></div>)
              : <div style={{ color: '#8b8b84' }}>{r.test || r.practice ? '개발 테스트·연습 결과는 업적에 반영되지 않습니다.' : '이번 세션에 달성한 업적이 없습니다.'}</div>}
          </div>
          <div>
            <div style={{ fontWeight: 800, marginBottom: 4 }}>내 기록</div>
            {r.me ? <>
              <div>전적: {r.me.wins}승 / {r.me.games}판 {r.test || r.practice ? <span style={{ color: '#8b8b84' }}>(이번 판 미반영)</span> : null}</div>
              <div style={{ color: r.me.notorious ? '#ff6a5a' : '#c8c2b0' }}>{r.me.notorious ? `영구 악명 — 불법 살해 ${r.me.illegalKills}회 (공동 승리로 지워지지 않음)` : `불법 살해 ${r.me.illegalKills}회 · 불법 공격 ${r.me.illegalHits}회`}</div>
              <div>현상금 포인트: {r.me.bountyPoints}</div>
            </> : <div style={{ color: '#8b8b84' }}>계정 기록을 불러올 수 없습니다 (저장소 없음).</div>}
          </div>
        </div>
      )}
      <div style={{ textAlign: 'center', marginTop: 16 }}>
        <button className="btn primary" data-testid="results-leave" onClick={() => leaveRoom()}>로비(메인 메뉴)로 돌아가기</button>
      </div>
    </div>
  );
}
function Stat({ k, v }: { k: string; v: React.ReactNode }) {
  return <div style={{ border: '1px solid #2a2a2a', padding: '5px 8px' }}><div style={{ color: '#8b8b84', fontSize: 11 }}>{k}</div><div style={{ fontWeight: 700 }}>{v}</div></div>;
}

export { STAGE_NAME };
