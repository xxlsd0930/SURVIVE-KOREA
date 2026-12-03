// 인벤토리(Tab) · 상자/트렁크 창 · 제작(K) · 성장 정보 — 모든 변경은 서버 응답(self/box/actResult) 후 반영
import { useState } from 'react';
import type { ItemStack, BoxRef, SkillId } from '../../../shared/protocol';
import { useStore, setState, getState } from '../store';
import { act, closeBox, useSoundFor } from '../actions';
import { data, itemName, itemDesc, GRADE_COLOR, GRADE_NAME, CAT_NAME, profName } from '../data';
import { itemIcon } from './icons';
import { sfx } from '../sfx';

const DRAG = 'application/x-sk-item';
type DragSrc = { from: 'inv' | 'box' | 'equip'; uid: number; box?: BoxRef; part?: string };
let dragging: DragSrc | null = null;

export const SKILL_NAME: Record<SkillId, string> = { endurance: '지구력', survival: '생존', crafting: '제작', driving: '운전', mechanics: '정비', medicine: '의학', combat: '전투' };

function grade(id: string) { return data.items[id]?.grade || 'common'; }

export function ItemCell({ it, size = 48, onClick, onContext, src, hint, selected }: { it: ItemStack | null; size?: number; onClick?: () => void; onContext?: (e: any) => void; src?: DragSrc; hint?: string; selected?: boolean }) {
  const [tip, setTip] = useState(false);
  const col = it ? GRADE_COLOR[grade(it.id)] : '#333';
  return (
    <div
      data-uid={it ? it.uid : undefined} data-from={src?.from}
      draggable={!!it && !!src}
      onDragStart={e => { if (!src) return; dragging = src; e.dataTransfer.setData(DRAG, JSON.stringify(src)); e.dataTransfer.effectAllowed = 'move'; }}
      onDragEnd={() => { dragging = null; }}
      onClick={onClick} onContextMenu={e => { e.preventDefault(); onContext?.(e); }}
      onMouseEnter={() => setTip(true)} onMouseLeave={() => setTip(false)}
      style={{ width: size, height: size, position: 'relative', border: `1px solid ${it ? col : '#33373b'}`, background: it ? `linear-gradient(180deg, ${col}22, #0d0f10)` : 'rgba(0,0,0,.45)', boxShadow: selected ? `0 0 0 2px #e8c860` : 'none', cursor: it ? 'grab' : 'default' }}>
      {it && <img src={itemIcon(it.id)} style={{ width: size - 10, height: size - 10, position: 'absolute', left: 5, top: 4, imageRendering: 'pixelated' }} />}
      {it && it.q > 1 && <span style={{ position: 'absolute', right: 2, bottom: 0, fontSize: 11, fontWeight: 800, textShadow: '0 0 2px #000,0 0 2px #000' }}>{it.q}</span>}
      {it && it.d != null && <div style={{ position: 'absolute', left: 2, bottom: 2, width: size - 4, height: 2, background: '#222' }}><div style={{ width: `${it.d}%`, height: 2, background: it.d < 25 ? '#d24a3a' : '#8fd08f' }} /></div>}
      {!it && hint && <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: '#555' }}>{hint}</span>}
      {tip && it && <ItemTip it={it} />}
    </div>
  );
}

function ItemTip({ it }: { it: ItemStack }) {
  const d = data.items[it.id];
  const g = grade(it.id);
  return (
    <div style={{ position: 'absolute', left: '105%', top: 0, zIndex: 80, width: 230, background: 'rgba(10,12,14,.97)', border: `1px solid ${GRADE_COLOR[g]}`, padding: 8, fontSize: 12, pointerEvents: 'none', lineHeight: 1.5 }}>
      <div style={{ fontSize: 14, fontWeight: 800, color: GRADE_COLOR[g] }}>{itemName(it.id)}</div>
      <div style={{ color: '#8b8b84' }}>{GRADE_NAME[g]} · {CAT_NAME[d?.cat || ''] || d?.cat || ''}{d?.region ? ` · ${d.region}` : ''}</div>
      {itemDesc(it.id).map((l, i) => <div key={i} style={{ color: l.startsWith('“') ? '#e0c890' : '#d9d6cc' }}>{l}</div>)}
      <div style={{ color: '#8b8b84', marginTop: 4 }}>수량 {it.q}{d ? ` · 무게 ${(d.w * it.q).toFixed(2)}kg` : ''}{it.d != null ? ` · 내구도 ${Math.round(it.d)}%` : ''}</div>
    </div>
  );
}

function readDrag(e: any): DragSrc | null {
  try { const s = e.dataTransfer.getData(DRAG); if (s) return JSON.parse(s); } catch { /* */ }
  return dragging;
}
const allow = (e: any) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; };

/** 아이템 사용 + 효과음 */
export function useItem(it: ItemStack) {
  act({ k: 'use', uid: it.uid }).then(r => { if (r.ok) useSoundFor(it.id); });
}

export function InventoryPanel() {
  const s = useStore();
  const self = s.self;
  const [tab, setTab] = useState<'inv' | 'skills'>('inv');
  const [menu, setMenu] = useState<{ it: ItemStack; x: number; y: number } | null>(null);
  if (!self) return null;
  const onDropInv = (slot: number) => (e: any) => {
    e.preventDefault();
    const src = readDrag(e); if (!src) return;
    if (src.from === 'inv') act({ k: 'move', uid: src.uid, slot });
    else if (src.from === 'box' && src.box) act({ k: 'take', box: src.box, uid: src.uid, slot }).then(r => { if (r.ok) sfx.play('loot', 0.7); });
    else if (src.from === 'equip' && src.part) act({ k: 'unequip', part: src.part as any });
  };
  const onDropQuick = (q: number) => (e: any) => {
    e.preventDefault();
    const src = readDrag(e); if (!src || src.from !== 'inv') return;
    act({ k: 'setQuick', q, uid: src.uid });
  };
  const onDropEquip = (e: any) => {
    e.preventDefault();
    const src = readDrag(e); if (!src || src.from !== 'inv') return;
    act({ k: 'equip', uid: src.uid });
  };
  const onDropGround = (e: any) => {
    e.preventDefault();
    const src = readDrag(e); if (!src || src.from !== 'inv') return;
    act({ k: 'drop', uid: src.uid });
  };
  const findUid = (uid: number | null) => (uid == null ? null : self.inv.find(i => i && i.uid === uid) || null);
  const eqParts: [keyof typeof self.equip, string][] = [['weapon', '무기'], ['body', '몸'], ['head', '머리'], ['bag', '가방']];
  const wPct = Math.min(100, (self.weight / Math.max(1, self.maxWeight)) * 100);
  return (
    <div className="panel" onMouseDown={e => e.stopPropagation()} onClick={() => setMenu(null)}
      style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-56%)', width: 560, padding: 14, zIndex: 30, background: 'rgba(14,16,18,.96)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <div style={{ fontSize: 18, fontWeight: 800, flex: 1 }}>인벤토리 <span style={{ fontSize: 12, color: '#8b8b84', fontWeight: 400 }}>· {profName(self.prof)} Lv.{self.profLv}</span></div>
        <button className={'btn' + (tab === 'inv' ? ' primary' : '')} style={{ padding: '4px 10px', fontSize: 13 }} onClick={() => setTab('inv')}>소지품</button>
        <button className={'btn' + (tab === 'skills' ? ' primary' : '')} style={{ padding: '4px 10px', fontSize: 13 }} onClick={() => setTab('skills')}>성장</button>
        <button className="btn" style={{ padding: '4px 10px', fontSize: 13 }} onClick={() => setState({ craftOpen: true, invOpen: false })}>제작 (K)</button>
        <button className="btn" style={{ padding: '4px 10px', fontSize: 13 }} onClick={() => { closeBox(); setState({ invOpen: false }); }}>닫기 (Tab)</button>
      </div>
      {tab === 'skills' ? <SkillsView /> : (
        <>
          <div style={{ display: 'flex', gap: 12 }}>
            <div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 48px)', gap: 4 }}>
                {self.inv.map((it, i) => (
                  <div key={i} onDragOver={allow} onDrop={onDropInv(i)}>
                    <ItemCell it={it} src={it ? { from: 'inv', uid: it.uid } : undefined}
                      onClick={() => { if (it && getState().box) act({ k: 'put', box: getState().box!.box, uid: it.uid }); }}
                      onContext={e => it && setMenu({ it, x: e.clientX, y: e.clientY })} />
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 8, fontSize: 12, color: '#8b8b84' }}>
                무게 {self.weight.toFixed(1)} / {self.maxWeight.toFixed(0)}kg · 칸 {self.inv.filter(Boolean).length}/{self.slots}
                <div style={{ height: 5, background: '#222', marginTop: 3 }}><div style={{ width: `${wPct}%`, height: 5, background: wPct > 90 ? '#d24a3a' : wPct > 70 ? '#e8891c' : '#8a8a5c' }} /></div>
              </div>
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 12, color: '#8b8b84', marginBottom: 4 }}>장비 (끌어다 놓아 장착)</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6 }} onDragOver={allow} onDrop={onDropEquip}>
                {eqParts.map(([part, label]) => (
                  <div key={part} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <ItemCell it={self.equip[part]} size={44} hint={label} src={self.equip[part] ? { from: 'equip', uid: self.equip[part]!.uid, part } : undefined}
                      onContext={() => self.equip[part] && act({ k: 'unequip', part })} />
                    <div style={{ fontSize: 11, lineHeight: 1.3 }}><div style={{ color: '#8b8b84' }}>{label}</div><div>{self.equip[part] ? itemName(self.equip[part]!.id) : '—'}</div></div>
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 12, color: '#8b8b84', margin: '10px 0 4px' }}>퀵슬롯 (아이템을 끌어다 놓기, 숫자키로 사용)</div>
              <div style={{ display: 'flex', gap: 4 }}>
                {self.quick.map((uid, q) => (
                  <div key={q} onDragOver={allow} onDrop={onDropQuick(q)} style={{ position: 'relative' }}>
                    <ItemCell it={findUid(uid)} size={40} selected={self.sel === q} onContext={() => act({ k: 'setQuick', q, uid: null })} />
                    <span style={{ position: 'absolute', left: 2, top: 0, fontSize: 9, color: '#aaa' }}>{q + 1}</span>
                  </div>
                ))}
              </div>
              <div onDragOver={allow} onDrop={onDropGround} style={{ marginTop: 10, border: '1px dashed #5a3a30', color: '#c08070', fontSize: 12, padding: 8, textAlign: 'center' }}>여기에 놓으면 바닥에 버리기</div>
            </div>
          </div>
          <div style={{ fontSize: 11, color: '#777', marginTop: 8 }}>좌클릭 드래그: 이동·합치기·장착·퀵슬롯 · 우클릭: 메뉴(사용/분할/버리기) · 상자가 열려 있을 때 클릭: 상자에 넣기</div>
        </>
      )}
      {menu && <ItemMenu it={menu.it} x={menu.x} y={menu.y} close={() => setMenu(null)} />}
    </div>
  );
}

function ItemMenu({ it, x, y, close }: { it: ItemStack; x: number; y: number; close: () => void }) {
  const d = data.items[it.id];
  const usable = !!d?.use;
  const equipable = !!(d?.weapon || d?.armor || it.id === 'bag');
  const [split, setSplit] = useState(Math.max(1, Math.floor(it.q / 2)));
  const b = getState().box;
  const btn = (label: string, f: () => void, dis = false) => <button className="btn" disabled={dis} style={{ padding: '5px 10px', fontSize: 13, textAlign: 'left' }} onClick={e => { e.stopPropagation(); f(); close(); }}>{label}</button>;
  return (
    <div onClick={e => e.stopPropagation()} style={{ position: 'fixed', left: x, top: y, zIndex: 90, display: 'flex', flexDirection: 'column', gap: 2, background: '#111', border: '1px solid #444', padding: 4, minWidth: 150 }}>
      <div style={{ fontSize: 12, color: GRADE_COLOR[grade(it.id)], padding: '2px 4px' }}>{itemName(it.id)} ×{it.q}</div>
      {usable && btn('사용', () => useItem(it))}
      {equipable && btn('장착', () => act({ k: 'equip', uid: it.uid }))}
      {b && btn('상자에 넣기', () => act({ k: 'put', box: b.box, uid: it.uid }))}
      {it.q > 1 && (
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', padding: '2px 4px' }}>
          <input type="number" min={1} max={it.q - 1} value={split} onChange={e => setSplit(Math.max(1, Math.min(it.q - 1, +e.target.value || 1)))} className="field" style={{ width: 60, padding: 4, fontSize: 12 }} />
          <button className="btn" style={{ padding: '4px 8px', fontSize: 12 }} onClick={e => { e.stopPropagation(); act({ k: 'split', uid: it.uid, q: split }); close(); }}>분할</button>
        </div>
      )}
      {btn('1개 버리기', () => act({ k: 'drop', uid: it.uid, q: 1 }))}
      {it.q > 1 && btn('모두 버리기', () => act({ k: 'drop', uid: it.uid }))}
    </div>
  );
}

function SkillsView() {
  const s = useStore().self!;
  return (
    <div>
      <div style={{ fontSize: 13, color: '#c9c5b6', marginBottom: 8 }}>행동으로 성장합니다 (Lv.1~5). 사망하거나 새 세션이 시작되면 초기화됩니다.</div>
      {(Object.keys(SKILL_NAME) as SkillId[]).map(k => {
        const sk = s.skills?.[k];
        if (!sk) return null;
        const pct = sk.next > 0 ? Math.min(100, (sk.xp / sk.next) * 100) : 100;
        return (
          <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, fontSize: 13 }}>
            <span style={{ width: 60 }}>{SKILL_NAME[k]}</span>
            <span style={{ width: 40, color: '#e0c890' }}>Lv.{sk.lv}</span>
            <div style={{ flex: 1, height: 8, background: '#222' }}><div style={{ width: `${pct}%`, height: 8, background: sk.next > 0 ? '#8a8a5c' : '#e0c890' }} /></div>
            <span style={{ width: 90, textAlign: 'right', color: '#8b8b84', fontSize: 11 }}>{sk.next > 0 ? `${Math.floor(sk.xp)} / ${sk.next}` : '최대'}</span>
          </div>
        );
      })}
      {s.buffs.length > 0 && <div style={{ marginTop: 10, fontSize: 13 }}>적용 중인 버프: {s.buffs.map(b => `${b.type} (${Math.ceil(b.left)}초)`).join(', ')}</div>}
    </div>
  );
}

/** 상자/트렁크/떨어진 물건 창 */
export function BoxPanel() {
  const s = useStore();
  const b = s.box;
  if (!b) return null;
  const onDrop = (e: any) => {
    e.preventDefault();
    const src = readDrag(e); if (!src || src.from !== 'inv') return;
    act({ k: 'put', box: b.box, uid: src.uid });
  };
  const title = b.box.t === 'v' ? '트렁크' : b.box.t === 'd' ? '떨어진 물건' : '상자';
  return (
    <div className="panel" onMouseDown={e => e.stopPropagation()} onDragOver={allow} onDrop={onDrop}
      style={{ position: 'absolute', right: 230, top: 110, width: 300, padding: 12, zIndex: 31, background: 'rgba(16,18,14,.96)', borderColor: '#6a6a3a' }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
        <div style={{ flex: 1 }}><div style={{ fontSize: 16, fontWeight: 800 }}>{b.name}</div><div style={{ fontSize: 11, color: '#8b8b84' }}>{title}{b.maxWeight ? ` · ${b.weight.toFixed(1)}/${b.maxWeight}kg` : ''}</div></div>
        <button className="btn" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => closeBox()}>닫기 (Esc)</button>
      </div>
      {b.items.length === 0 ? <div style={{ color: '#8b8b84', fontSize: 13, padding: '16px 0', textAlign: 'center' }}>비어 있습니다.</div> : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 48px)', gap: 4 }}>
          {b.items.map(it => (
            <ItemCell key={it.uid} it={it} src={{ from: 'box', uid: it.uid, box: b.box }}
              onClick={() => act({ k: 'take', box: b.box, uid: it.uid }).then(r => { if (r.ok) sfx.play('loot', 0.7); })} />
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
        <button className="btn primary" style={{ flex: 1, padding: '6px 8px', fontSize: 13 }} disabled={!b.items.length} onClick={() => act({ k: 'takeAll', box: b.box }).then(r => { if (r.ok) sfx.play('loot'); })}>모두 가져가기</button>
      </div>
      <div style={{ fontSize: 11, color: '#777', marginTop: 6 }}>아이템 클릭: 가져가기 · 인벤토리에서 끌어오기: 넣기</div>
    </div>
  );
}

/** 제작 메뉴 */
export function CraftPanel() {
  const s = useStore();
  const self = s.self;
  if (!self) return null;
  const have = (id: string) => self.inv.reduce((n, i) => n + (i && i.id === id ? i.q : 0), 0);
  return (
    <div className="panel" onMouseDown={e => e.stopPropagation()} style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-55%)', width: 560, maxHeight: '76vh', overflowY: 'auto', padding: 14, zIndex: 30, background: 'rgba(14,16,18,.96)' }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 10 }}>
        <div style={{ fontSize: 18, fontWeight: 800, flex: 1 }}>제작 · 수리</div>
        <button className="btn" style={{ padding: '4px 10px', fontSize: 13 }} onClick={() => setState({ craftOpen: false, invOpen: true })}>인벤토리</button>
        <button className="btn" style={{ padding: '4px 10px', fontSize: 13, marginLeft: 6 }} onClick={() => setState({ craftOpen: false })}>닫기 (K)</button>
      </div>
      {self.job && <div style={{ marginBottom: 8, color: '#e0c890', fontSize: 13 }}>진행 중: {self.job.label} — {Math.ceil(self.job.left)}초 <button className="btn" style={{ padding: '2px 8px', fontSize: 12, marginLeft: 6 }} onClick={() => act({ k: 'cancelJob' })}>취소</button></div>}
      {data.recipes.map(r => {
        const ok = r.in.every(i => have(i.id) >= i.q);
        const repair = r.kind === 'repairWeapon' ? self.equip.weapon : r.kind === 'repairArmor' ? self.equip.body : undefined;
        const repairOk = r.kind ? !!repair && (repair.d ?? 100) < 100 : true;
        const can = ok && repairOk && !r.disabled && !self.job;
        return (
          <div key={r.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: 8, borderBottom: '1px solid #26292c', opacity: r.disabled ? 0.5 : 1 }}>
            <div style={{ width: 44 }}>{r.out ? <ItemCell it={{ uid: -1, id: r.out.id, q: r.out.q }} size={42} /> : <div style={{ width: 42, height: 42, border: '1px solid #555', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20 }}>🔧</div>}</div>
            <div style={{ flex: 1, fontSize: 13 }}>
              <div style={{ fontWeight: 700 }}>{r.name}</div>
              <div style={{ color: '#8b8b84', fontSize: 12 }}>
                재료: {r.in.map(i => <span key={i.id} style={{ color: have(i.id) >= i.q ? '#8fd08f' : '#d27a6a', marginRight: 6 }}>{itemName(i.id)} {have(i.id)}/{i.q}</span>)}
              </div>
              {r.kind && <div style={{ fontSize: 12, color: '#8b8b84' }}>대상: {repair ? `${itemName(repair.id)} (내구도 ${Math.round(repair.d ?? 100)}%)` : '장착한 장비 없음'}</div>}
              <div style={{ fontSize: 12, color: '#8b8b84' }}>소요시간: {r.time ? `${r.time}초` : '서버 기준 (몇 초)'}</div>
              {r.disabled && <div style={{ fontSize: 12, color: '#c2a060' }}>{r.reason}</div>}
            </div>
            <button className="btn primary" disabled={!can} style={{ padding: '6px 12px', fontSize: 13 }} onClick={() => act({ k: 'craft', recipe: r.id })}>제작</button>
          </div>
        );
      })}
    </div>
  );
}
