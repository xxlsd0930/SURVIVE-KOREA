// 서버 대기실 (로비)
import { useState, useRef, useEffect } from 'react';
import { useStore, toast } from '../store';
import { net } from '../net';
import { leaveRoom } from '../session';
import { Shell } from './Menus';

export function Lobby() {
  const s = useStore();
  const room = s.room;
  const me = s.lobbyPlayers.find(p => p.id === s.you);
  const host = !!me?.host;
  const connected = s.lobbyPlayers.filter(p => p.connected).length;
  const allReady = s.lobbyPlayers.filter(p => p.connected).every(p => p.ready);
  const enough = room ? connected >= room.minPlayers : false;
  const practice = room?.mode === 'practice';
  const generating = room?.phase === 'generating';
  if (!room) return <Shell wide><div className="panel" style={{ padding: 24 }}>방 정보를 불러오는 중…</div></Shell>;
  return (
    <Shell wide>
      <div className="panel" style={{ width: 860, maxWidth: '95vw', padding: 22, display: 'flex', gap: 20 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
            <div>
              <div style={{ fontSize: 22, fontWeight: 800 }}>{room.name}</div>
              <div style={{ fontSize: 13, color: '#8b8b84', marginTop: 4 }}>
                {practice ? <span className="tag warn">연습 모드 · 1인 · 실제 멀티플레이 아님</span> : <span className="tag ok">{room.isPublic ? '공개 서버' : '비공개 서버'}</span>}
                <span style={{ marginLeft: 8 }}>참가 인원 {s.lobbyPlayers.length} / {room.max}</span>
                {!practice && <span style={{ marginLeft: 8 }}>최소 시작 인원 {room.minPlayers}명</span>}
              </div>
            </div>
            {room.code && (
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 11, color: '#8b8b84' }}>방 코드</div>
                <div style={{ fontSize: 30, fontWeight: 900, letterSpacing: '.25em', color: '#e8891c', cursor: 'pointer' }} title="클릭해서 복사"
                  onClick={() => { navigator.clipboard?.writeText(room.code!).then(() => toast('방 코드를 복사했습니다'), () => toast(room.code!)); }}>{room.code}</div>
              </div>
            )}
          </div>
          <div style={{ border: '1px solid var(--line)', marginBottom: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 80px 80px 90px 70px', padding: '7px 12px', fontSize: 12, color: '#8b8b84', borderBottom: '1px solid var(--line)' }}>
              <span>닉네임</span><span>악명</span><span>준비</span><span>연결</span><span>핑</span>
            </div>
            {s.lobbyPlayers.map(p => (
              <div key={p.id} style={{ display: 'grid', gridTemplateColumns: '1fr 80px 80px 90px 70px', padding: '8px 12px', borderBottom: '1px solid #222', alignItems: 'center', background: p.id === s.you ? 'rgba(74,163,255,.08)' : undefined }}>
                <span style={{ color: p.notoriety ? '#ff5a4a' : undefined }}>{p.host && <span title="방장" style={{ color: '#e8b84a' }}>★ </span>}{p.name}{p.id === s.you && <span style={{ color: '#8b8b84' }}> (나)</span>}</span>
                <span style={{ color: p.notoriety ? '#ff4a3a' : '#8b8b84' }} title="계정 영구 악명 (불법 살해 기록)">{p.notoriety ? '악명' : '—'}{p.wanted ? ' · 수배' : ''}</span>
                <span style={{ color: p.ready ? '#8fd08f' : '#8b8b84' }}>{p.ready ? '준비 완료' : '대기'}</span>
                <span style={{ color: p.connected ? '#8fd08f' : '#f08a70' }}>{p.connected ? '● 접속' : '○ 끊김'}</span>
                <span style={{ fontSize: 13 }}>{p.connected ? `${p.ping}ms` : '-'}</span>
              </div>
            ))}
          </div>
          <div style={{ minHeight: 48, marginBottom: 12, fontSize: 15 }}>
            {generating && <div style={{ color: '#e0c890' }}>⏳ 대한민국 지도 생성 중… {s.genProgress || ''}</div>}
            {s.countdown != null && <div style={{ fontSize: 26, fontWeight: 900, color: '#e8891c' }}>{Math.ceil(s.countdown)}초 후 게임 시작</div>}
            {!generating && s.countdown == null && !practice && (
              <div style={{ color: '#b0ad9f' }}>
                {!enough ? `시작하려면 최소 ${room.minPlayers}명이 접속해야 합니다.` : allReady ? '모두 준비 완료 — 곧 시작합니다.' : '모든 참가자가 준비하면 자동으로 카운트다운이 시작됩니다.'}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className={'btn' + (me?.ready ? '' : ' primary')} disabled={generating && !practice} onClick={() => net.send({ t: 'setReady', ready: !me?.ready })} style={{ minWidth: 140 }}>
              {me?.ready ? '준비 취소' : '준비'}
            </button>
            {(host || practice) && (
              <button className="btn" disabled={generating || (!practice && !enough) || s.countdown != null} onClick={() => net.send({ t: 'startGame' })} title={!enough ? `최소 ${room.minPlayers}명 필요` : ''}>
                {practice ? '연습 시작' : '강제 시작 (방장)'}
              </button>
            )}
            <div style={{ flex: 1 }} />
            <button className="btn danger" onClick={() => leaveRoom()}>나가기</button>
          </div>
        </div>
        <ChatBox height={360} />
      </div>
    </Shell>
  );
}

export function ChatBox({ height, compact }: { height: number; compact?: boolean }) {
  const s = useStore();
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [s.chat.length]);
  const send = () => {
    const t = text.trim();
    if (t) net.send({ t: 'chat', ch: 'all', text: t.slice(0, 120) });
    setText('');
  };
  return (
    <div style={{ width: compact ? 340 : 280, display: 'flex', flexDirection: 'column' }}>
      {!compact && <div style={{ fontWeight: 700, marginBottom: 8 }}>대기실 채팅</div>}
      <div ref={box} style={{ height, overflowY: 'auto', background: 'rgba(0,0,0,.35)', border: '1px solid var(--line)', padding: 8, fontSize: 13, lineHeight: 1.5 }}>
        {s.chat.map(c => (
          <div key={c.id} style={{ color: c.kind === 'system' ? '#c2a060' : c.kind === 'alert' ? '#ff9a5a' : '#ddd' }}>
            {c.from ? <b style={{ color: '#9cc8ff' }}>{c.from}: </b> : null}{c.text}
          </div>
        ))}
      </div>
      <input className="field" value={text} maxLength={120} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') send(); }} placeholder="메시지 입력 후 Enter" style={{ marginTop: 6 }} />
    </div>
  );
}
