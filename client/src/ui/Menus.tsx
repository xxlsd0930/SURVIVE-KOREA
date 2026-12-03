// 메인 메뉴 · 닉네임 · 서버 선택 · 친구와 플레이 · 게임 방법 · 설정 · 제작진 · 세션 종료
import { useEffect, useState } from 'react';
import { useStore, setState, loadSettings, saveSettings, toast } from '../store';
import { net, loadProfile } from '../net';
import { leaveRoom } from '../session';
import { MenuBackground, AlertTicker } from './MenuBackground';
import type { RoomInfo } from '../../../shared/protocol';

const PHASE_LABEL: Record<string, string> = { generating: '지도 생성 중', lobby: '대기실', countdown: '시작 직전', playing: '게임 중', ended: '종료' };
const MODE_LABEL: Record<string, string> = { multi: '멀티플레이', friends: '친구 방', practice: '연습 모드' };

export function Shell({ children, wide }: { children: any; wide?: boolean }) {
  const s = useStore();
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <MenuBackground />
      <AlertTicker />
      <div style={{ position: 'absolute', top: 14, right: 18, fontSize: 12, color: s.conn === 'open' ? '#8fd08f' : '#f08a70' }}>
        ● {s.conn === 'open' ? `서버 연결됨 (${s.ping}ms)` : s.conn === 'connecting' ? '서버 연결 중…' : '연결 끊김 — 재시도 중'}
        {s.profile && <span style={{ color: '#aaa', marginLeft: 10 }}>{s.profile.name}</span>}
      </div>
      <div style={{ position: 'absolute', inset: 0, bottom: 34, display: 'flex', alignItems: 'center', justifyContent: wide ? 'center' : 'flex-start', padding: wide ? 20 : '0 0 0 7vw', pointerEvents: 'none' }}>
        <div style={{ pointerEvents: 'auto' }}>{children}</div>
      </div>
    </div>
  );
}

function Title() {
  return (
    <div style={{ marginBottom: 26 }}>
      <div style={{ fontSize: 50, fontWeight: 900, letterSpacing: '-.02em', color: '#e9e4d2', textShadow: '0 3px 0 #000, 0 0 24px rgba(232,137,28,.35)' }}>대한민국에서 살아남기</div>
      <div style={{ fontSize: 20, letterSpacing: '.5em', color: '#e8891c', fontWeight: 700, marginTop: 2 }}>SURVIVE KOREA</div>
      <div style={{ fontSize: 12, color: '#8b8b84', marginTop: 8 }}>개발 빌드 · Phase 2 (생존·파밍·성장·차량)</div>
    </div>
  );
}

export function NameEntry() {
  const [name, setName] = useState(loadProfile().name || '');
  const ok = name.trim().length >= 2 && name.trim().length <= 12;
  const go = () => {
    if (!ok) return;
    const n = name.trim();
    try { const p = loadProfile(); localStorage.setItem('sk.profile', JSON.stringify({ ...p, name: n })); } catch { /* */ }
    net.send({ t: 'setName', name: n });
    net.name = n;
    setState({ screen: 'menu' });
  };
  return (
    <Shell>
      <Title />
      <div className="panel" style={{ padding: 22, width: 380 }}>
        <div style={{ marginBottom: 10, fontWeight: 700 }}>생존자 닉네임</div>
        <input className="field" autoFocus value={name} maxLength={12} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && go()} style={{ width: '100%' }} placeholder="2~12자" />
        <div style={{ fontSize: 12, color: '#8b8b84', margin: '8px 0 14px' }}>게스트 계정으로 저장됩니다 (이 브라우저에만 보관). 실제 이름·개인정보는 입력하지 마세요.</div>
        <button className="btn primary" disabled={!ok} onClick={go} style={{ width: '100%' }}>확인</button>
      </div>
    </Shell>
  );
}

export function MainMenu() {
  const s = useStore();
  const items: [string, () => void, boolean, string?][] = [
    ['게임 시작', () => net.send({ t: 'quickMatch' }), true, '빠른 매칭으로 공개 서버 참가'],
    ['빠른 매칭', () => net.send({ t: 'quickMatch' }), true],
    ['서버 선택', () => { net.send({ t: 'listRooms' }); setState({ screen: 'browser' }); }, true],
    ['친구와 플레이', () => setState({ screen: 'friends' }), true],
    ['연습 모드', () => net.send({ t: 'createRoom', name: `${s.profile?.name || '나'}의 연습`, mode: 'practice', isPublic: false }), true, '혼자 플레이 · 실제 멀티플레이와 구분'],
    ['생존 기록', () => {}, false, 'Phase 5 예정'],
    ['범죄 기록', () => {}, false, 'Phase 4 예정'],
    ['게임 방법', () => setState({ screen: 'howto' }), true],
    ['설정', () => setState({ screen: 'settings' }), true],
    ['제작진', () => setState({ screen: 'credits' }), true],
  ];
  const offline = s.conn !== 'open';
  return (
    <Shell>
      <Title />
      {s.resumeRoom && (
        <button className="btn primary" style={{ width: 340, marginBottom: 12, background: '#6a3a12', borderColor: '#e8891c' }} onClick={() => net.send({ t: 'joinRoom', roomId: s.resumeRoom! })}>
          ↻ 이전 게임으로 돌아가기
        </button>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: 340 }}>
        {items.map(([label, fn, enabled, hint], i) => (
          <button key={label} className={'btn' + (i === 0 ? ' primary' : '')} disabled={!enabled || (offline && i < 5)} onClick={fn}
            style={{ textAlign: 'left', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '11px 16px', fontSize: i === 0 ? 18 : 15, fontWeight: i === 0 ? 800 : 500 }}>
            <span>{label}</span>
            {hint && <span className={'tag' + (enabled ? '' : ' soon')} style={{ fontWeight: 400 }}>{hint}</span>}
          </button>
        ))}
      </div>
    </Shell>
  );
}

export function ServerBrowser() {
  const s = useStore();
  const [code, setCode] = useState('');
  const [name, setName] = useState(`${s.profile?.name || '생존자'}의 서버`);
  const [pub, setPub] = useState(true);
  useEffect(() => {
    net.send({ t: 'listRooms' });
    const iv = setInterval(() => net.send({ t: 'listRooms' }), 3000);
    return () => clearInterval(iv);
  }, []);
  const rooms = s.rooms.filter(r => r.mode !== 'practice');
  return (
    <Shell wide>
      <div className="panel" style={{ width: 760, maxWidth: '94vw', padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ fontSize: 22, fontWeight: 800 }}>서버 선택</div>
          <button className="btn" onClick={() => setState({ screen: 'menu' })}>← 뒤로</button>
        </div>
        <div style={{ border: '1px solid var(--line)', maxHeight: 300, overflowY: 'auto', marginBottom: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px 90px 110px 90px', padding: '8px 12px', fontSize: 12, color: '#8b8b84', borderBottom: '1px solid var(--line)' }}>
            <span>서버 이름</span><span>모드</span><span>인원</span><span>상태</span><span></span>
          </div>
          {rooms.length === 0 && <div style={{ padding: 18, color: '#8b8b84' }}>열린 공개 서버가 없습니다. 새 서버를 만들어 보세요.</div>}
          {rooms.map((r: RoomInfo) => (
            <div key={r.id} style={{ display: 'grid', gridTemplateColumns: '1fr 110px 90px 110px 90px', padding: '9px 12px', borderBottom: '1px solid #222', alignItems: 'center' }}>
              <span>{r.name}</span><span style={{ fontSize: 13 }}>{MODE_LABEL[r.mode]}</span>
              <span>{r.players} / {r.max}</span><span style={{ fontSize: 13, color: r.phase === 'playing' ? '#e8891c' : '#8fd08f' }}>{PHASE_LABEL[r.phase]}</span>
              <button className="btn" disabled={r.players >= r.max || r.phase === 'ended'} onClick={() => net.send({ t: 'joinRoom', roomId: r.id })} style={{ padding: '5px 10px' }}>참가</button>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 18 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>새 서버 만들기</div>
            <input className="field" value={name} maxLength={24} onChange={e => setName(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
            <label style={{ fontSize: 14, display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
              <input type="checkbox" checked={pub} onChange={e => setPub(e.target.checked)} /> 공개 서버 (해제 시 방 코드로만 참가)
            </label>
            <button className="btn primary" onClick={() => net.send({ t: 'createRoom', name: name.trim() || '서버', mode: 'multi', isPublic: pub })}>서버 생성</button>
          </div>
          <div style={{ width: 240 }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>방 코드로 참가</div>
            <input className="field" value={code} maxLength={8} onChange={e => setCode(e.target.value.toUpperCase())} placeholder="예: K7Q2XP" style={{ width: '100%', marginBottom: 8, letterSpacing: '.2em' }} />
            <button className="btn" disabled={code.length < 4} onClick={() => net.send({ t: 'joinRoom', code })}>참가</button>
          </div>
        </div>
      </div>
    </Shell>
  );
}

export function Friends() {
  const s = useStore();
  const [code, setCode] = useState('');
  return (
    <Shell wide>
      <div className="panel" style={{ width: 560, padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ fontSize: 22, fontWeight: 800 }}>친구와 플레이</div>
          <button className="btn" onClick={() => setState({ screen: 'menu' })}>← 뒤로</button>
        </div>
        <p style={{ color: '#b0ad9f', fontSize: 14, marginTop: 0 }}>비공개 방을 만들면 방 코드가 발급됩니다. 친구에게 코드를 알려 주세요. 공개 목록에는 나타나지 않습니다.</p>
        <button className="btn primary" style={{ width: '100%', marginBottom: 18 }} onClick={() => net.send({ t: 'createRoom', name: `${s.profile?.name || '생존자'}의 친구 방`, mode: 'friends', isPublic: false })}>비공개 방 만들기</button>
        <div style={{ fontWeight: 700, marginBottom: 8 }}>친구의 방 코드 입력</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input className="field" value={code} maxLength={8} onChange={e => setCode(e.target.value.toUpperCase())} onKeyDown={e => e.key === 'Enter' && code.length >= 4 && net.send({ t: 'joinRoom', code })} style={{ flex: 1, fontSize: 22, letterSpacing: '.3em', textAlign: 'center' }} placeholder="CODE" />
          <button className="btn" disabled={code.length < 4} onClick={() => net.send({ t: 'joinRoom', code })}>참가</button>
        </div>
      </div>
    </Shell>
  );
}

export function HowTo() {
  const keys: [string, string, string][] = [
    ['WASD', '이동 (화면 기준)', '구현'], ['Shift', '달리기', '구현'], ['마우스', '조준·바라보는 방향', '구현'], ['마우스 휠', '확대/축소', '구현'],
    ['Enter', '채팅', '구현'], ['M', '대한민국 전체 지도', '구현 (기본)'], ['ESC', '메뉴', '구현'], ['F3', '디버그 정보', '구현'],
    ['좌클릭', '공격 (연습용 표적·적대 NPC · 플레이어 공격은 Phase 4)', '구현'], ['E', '조사·상호작용 (상자 열기, 차량 메뉴, 의료진·구조대원)', '구현'], ['F', '차량 탑승/하차', '구현'],
    ['Tab', '인벤토리 (드래그로 이동·장착·퀵슬롯)', '구현'], ['K', '제작 메뉴', '구현'], ['1~6', '퀵슬롯 선택 (음식·약은 바로 사용)', '구현'],
    ['W/S', '운전: 가속 / 감속·후진', '구현'], ['A/D', '운전: 좌우 회전', '구현'], ['Space', '운전: 브레이크', '구현'], ['H', '경적', '구현'],
    ['M 지도 클릭', '웨이포인트 지정 (우클릭: 해제)', '구현'], ['R', '재장전', '자동 (별도 키 없음)'], ['우클릭', '보조 행동', 'Phase 4 예정'],
    ['C', '범죄자 목록', 'Phase 4 예정'], ['P', '파티', 'Phase 4 예정'],
  ];
  return (
    <Shell wide>
      <div className="panel" style={{ width: 720, maxWidth: '94vw', padding: 24, maxHeight: '82vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontSize: 22, fontWeight: 800 }}>게임 방법</div>
          <button className="btn" onClick={() => setState({ screen: 'menu' })}>← 뒤로</button>
        </div>
        <p style={{ color: '#c9c5b6', lineHeight: 1.6 }}>
          대한민국 어디서든 태어나 무작위 재앙 속에서 살아남고, 최종적으로 서울의 <b>세상 정상화 버튼</b>을 작동시키는 것이 목표입니다.
        </p>
        <div className="panel" style={{ padding: 12, background: '#1d1a12', borderColor: '#5a4a2a', fontSize: 14, color: '#e0c890', lineHeight: 1.6, marginBottom: 14 }}>
          현재 빌드는 <b>Phase 2</b>입니다. 지금 할 수 있는 것: 출생 지역·직업 선택, 건물 탐색과 파밍, 인벤토리·퀵슬롯, 음식·물·의약품으로 생존 상태 관리,
          지역 특산품, 행동으로 숙련도 성장, 제작·수리, 차량 탑승·운전·주유·수리(여럿이 함께 탑승), 사망과 재출생.
          재난·좀비·약탈자(Phase 3), PvP·악명·파티(Phase 4), 서울 최종 보스(Phase 5)는 아직 구현되지 않았습니다.
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr 120px', rowGap: 6, fontSize: 14 }}>
          {keys.map(([k, d, st]) => (
            <div key={k} style={{ display: 'contents' }}>
              <span style={{ fontFamily: 'monospace', color: '#e8891c' }}>{k}</span><span>{d}</span>
              <span className={'tag ' + (st.startsWith('구현') ? 'ok' : 'soon')} style={{ justifySelf: 'start' }}>{st}</span>
            </div>
          ))}
        </div>
        <p style={{ fontSize: 13, color: '#8b8b84', marginTop: 16 }}>지도는 실제 대한민국의 해안선·도시 위치·주요 강·고속도로를 참고해 게임용으로 압축·근사한 것이며 실제 지리 데이터가 아닙니다. 모든 재난문자와 뉴스는 게임 속 가상 상황입니다.</p>
      </div>
    </Shell>
  );
}

export function SettingsPage() {
  const s = useStore();
  const [st, setSt] = useState(loadSettings());
  const [name, setName] = useState(s.profile?.name || '');
  const upd = (p: any) => { const n = { ...st, ...p }; setSt(n); saveSettings(n); };
  return (
    <Shell wide>
      <div className="panel" style={{ width: 520, padding: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div style={{ fontSize: 22, fontWeight: 800 }}>설정</div>
          <button className="btn" onClick={() => setState({ screen: 'menu' })}>← 뒤로</button>
        </div>
        <div style={{ marginBottom: 16 }}>
          <div style={{ marginBottom: 6 }}>닉네임</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="field" value={name} maxLength={12} onChange={e => setName(e.target.value)} style={{ flex: 1 }} />
            <button className="btn" disabled={name.trim().length < 2} onClick={() => { net.send({ t: 'setName', name: name.trim() }); net.name = name.trim(); toast('닉네임 변경 요청을 보냈습니다'); }}>변경</button>
          </div>
        </div>
        <div style={{ marginBottom: 16 }}>
          <div style={{ marginBottom: 6 }}>기본 확대 배율: {st.zoom.toFixed(1)}x</div>
          <input type="range" min={1} max={3} step={0.1} value={st.zoom} onChange={e => upd({ zoom: +e.target.value })} style={{ width: '100%' }} />
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 16 }}>
          <input type="checkbox" checked={st.showNames} onChange={e => upd({ showNames: e.target.checked })} /> 캐릭터 위 닉네임 표시
        </label>
        <div style={{ marginBottom: 16 }}>
          <div style={{ marginBottom: 6 }}>효과음 음량: {Math.round(st.volume * 100)}% <span className="tag">합성 효과음 (임시)</span></div>
          <input type="range" min={0} max={1} step={0.05} value={st.volume} onChange={e => upd({ volume: +e.target.value })} style={{ width: '100%' }} />
          <div style={{ margin: '8px 0 6px' }}>재난 경보음 음량: {Math.round(st.alertVolume * 100)}% <span className="tag">긴급재난문자 알림</span></div>
          <input type="range" min={0} max={1} step={0.05} value={st.alertVolume} onChange={e => upd({ alertVolume: +e.target.value })} style={{ width: '100%' }} />
        </div>
        <div style={{ borderTop: '1px solid #333', paddingTop: 12, marginBottom: 10, fontWeight: 700 }}>그래픽 <span style={{ fontWeight: 400, fontSize: 12, color: '#8b8b84' }}>— 화면 표현만 바뀌며 게임 규칙(이동·충돌·시야·밤 어둠)은 같습니다</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '130px 1fr', gap: '8px 10px', alignItems: 'center', marginBottom: 16, fontSize: 14 }}>
          <span>그래픽 품질</span>
          <select className="field" value={st.gfx} onChange={e => upd({ gfx: e.target.value })}>
            <option value="high">높음 (장식·물결 모두)</option><option value="medium">중간 (물결 절반)</option><option value="low">낮음 (풀·바위 장식, 물결 끔)</option>
          </select>
          <span>FPS 상한</span>
          <select className="field" value={st.fpsCap} onChange={e => upd({ fpsCap: +e.target.value })}>
            <option value={0}>모니터 주사율</option><option value={144}>144</option><option value={120}>120</option><option value={60}>60</option><option value={30}>30</option>
          </select>
          <span>내부 해상도</span>
          <select className="field" value={st.renderScale} onChange={e => upd({ renderScale: +e.target.value })}>
            <option value={1}>100%</option><option value={0.75}>75%</option><option value={0.5}>50% (저사양)</option>
          </select>
          <span>조명</span>
          <select className="field" value={st.lighting} onChange={e => upd({ lighting: e.target.value })}>
            <option value="high">부드러운 손전등 원</option><option value="low">단순 원 (가벼움)</option>
          </select>
          <span>카메라 부드러움</span>
          <select className="field" value={st.camSmooth} onChange={e => upd({ camSmooth: e.target.value })}>
            <option value="normal">보통</option><option value="strong">강하게</option><option value="off">끔 (즉시 따라감)</option>
          </select>
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
          <input type="checkbox" checked={st.shadows} onChange={e => upd({ shadows: e.target.checked })} /> 캐릭터 그림자
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 16 }}>
          <input type="checkbox" checked={st.shake} onChange={e => upd({ shake: e.target.checked })} /> 화면 흔들림 (충돌·지진)
        </label>
        <div style={{ fontSize: 12, color: '#8b8b84', marginBottom: 12 }}>내부 해상도는 다음에 게임 화면을 열 때(또는 창 크기를 바꿀 때) 적용됩니다. F3: 성능 모니터.</div>
        <div style={{ opacity: .5 }}>키 설정 변경 <span className="tag soon">예정</span></div>
      </div>
    </Shell>
  );
}

export function Credits() {
  return (
    <Shell wide>
      <div className="panel" style={{ width: 560, padding: 24, lineHeight: 1.7 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontSize: 22, fontWeight: 800 }}>제작진</div>
          <button className="btn" onClick={() => setState({ screen: 'menu' })}>← 뒤로</button>
        </div>
        <p>기획: Nvidia AI Campus 교육과정 프로젝트 팀</p>
        <p>개발: Claude (Main / World / Server / Design / QA 에이전트 분업)</p>
        <p style={{ color: '#8b8b84', fontSize: 13 }}>
          그래픽·캐릭터는 코드로 생성한 임시 에셋입니다. Project Zomboid·PUBG 등 참고 게임의 이미지·코드·사운드를 사용하지 않았습니다.
          지도는 수기로 입력한 근사 좌표 기반의 게임용 지도입니다. 폰트: 시스템 한글 폰트(Noto Sans CJK 등).
        </p>
      </div>
    </Shell>
  );
}

export function Ended() {
  const s = useStore();
  return (
    <Shell wide>
      <div className="panel" style={{ width: 520, padding: 26, textAlign: 'center' }}>
        <div style={{ fontSize: 26, fontWeight: 900, color: '#e8891c', marginBottom: 10 }}>세션 종료</div>
        <p>{s.sessionEndReason || '게임이 종료되었습니다.'}</p>
        <p style={{ fontSize: 13, color: '#c2a060' }}>결과 화면·승리/패배 판정은 Phase 5에서 구현 예정입니다.</p>
        <button className="btn primary" onClick={() => leaveRoom()}>메인 메뉴로</button>
      </div>
    </Shell>
  );
}
