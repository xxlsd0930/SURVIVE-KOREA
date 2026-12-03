// 아이템 픽셀 아이콘 — 코드로 그린 임시 에셋 (24x24, CSS 로 확대)
import { data } from '../data';

const cache = new Map<string, string>();
const S = 24;

const SPECIAL_TINT: Record<string, string> = {
  busan_eomuk: '#d9a35a', namyangju_pear: '#e5d27a', ulsan_pear: '#e8dc8a', daegu_apple: '#d8382e', daejeon_bread: '#c88a3a',
  jeonju_bibimbap: '#c8502a', jeju_gyul: '#f08a1c', gangneung_coffee: '#5a3a22', pohang_gwamegi: '#6a3a2a', incheon_jjajang: '#2a1a10',
  gwangju_tteokgalbi: '#7a3a22', suwon_galbi: '#8a3a2a', chuncheon_dakgalbi: '#c0401e', cheonan_hodu: '#a86a2a', yeosu_gatkimchi: '#7a2a2a',
  mokpo_nakji: '#a04a5a', gyeongju_bread: '#b07a3a',
};

export function itemIcon(id: string): string {
  let u = cache.get(id);
  if (u) return u;
  const c = document.createElement('canvas'); c.width = S; c.height = S;
  const g = c.getContext('2d')!;
  const px = (x: number, y: number, w: number, h: number, col: string) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
  const d = data.items[id];
  const cat = d?.cat || 'material';
  switch (true) {
    case id === 'water' || id === 'dirty_water':
      px(9, 3, 6, 3, '#2a6ab0'); px(7, 6, 10, 15, id === 'water' ? '#9ad0f0' : '#8a8a5a'); px(8, 9, 8, 5, '#e8f4fa'); break;
    case id === 'soda' || id === 'energy':
      px(8, 4, 8, 17, id === 'soda' ? '#c0302a' : '#2a2a2a'); px(8, 4, 8, 2, '#bbb'); px(9, 9, 6, 4, id === 'soda' ? '#fff' : '#8fd02a'); break;
    case cat === 'drink': px(8, 4, 8, 16, '#7ab0d0'); break;
    case id === 'ramyeon': px(5, 9, 14, 11, '#e8d8b0'); px(5, 9, 14, 3, '#c0302a'); px(7, 13, 10, 2, '#a02020'); break;
    case id === 'dosirak': px(3, 8, 18, 11, '#2a2a2a'); px(4, 9, 8, 9, '#f0f0e8'); px(13, 9, 7, 4, '#d86a2a'); px(13, 14, 7, 4, '#4a8a3a'); break;
    case id === 'kimbap': g.fillStyle = '#1a2a1a'; g.beginPath(); g.moveTo(12, 3); g.lineTo(21, 20); g.lineTo(3, 20); g.closePath(); g.fill(); px(8, 13, 8, 5, '#f0f0e8'); break;
    case id === 'canned': px(6, 6, 12, 14, '#8a8a8a'); px(6, 10, 12, 6, '#c06a2a'); px(6, 6, 12, 2, '#bbb'); break;
    case id === 'chocolate' || id === 'snack': px(5, 5, 14, 14, id === 'chocolate' ? '#5a3020' : '#e0a030'); px(7, 7, 10, 3, '#fff6'); break;
    case cat === 'special': {
      const t = SPECIAL_TINT[id] || '#c08040';
      g.fillStyle = t; g.beginPath(); g.arc(12, 13, 8, 0, Math.PI * 2); g.fill();
      px(9, 8, 4, 3, '#fff5'); px(4, 19, 16, 2, '#0004');
      g.fillStyle = '#ffd860'; g.font = 'bold 9px sans-serif'; g.fillText('★', 15, 9);
      break;
    }
    case cat === 'food': px(5, 8, 14, 11, '#c89a5a'); px(5, 8, 14, 3, '#e0c080'); break;
    case id === 'bandage': px(4, 8, 16, 8, '#f0ece0'); px(4, 11, 16, 2, '#d0c8b0'); break;
    case id === 'firstaid': px(4, 6, 16, 13, '#e8e8e2'); px(10, 8, 4, 9, '#c0302a'); px(7, 11, 10, 3, '#c0302a'); break;
    case cat === 'med': px(8, 4, 8, 16, '#e0e0f0'); px(8, 4, 8, 5, id === 'antiviral' ? '#8a4ac0' : '#2a8a4a'); break;
    case id === 'pipe': g.strokeStyle = '#9a9a96'; g.lineWidth = 3; g.beginPath(); g.moveTo(4, 20); g.lineTo(20, 4); g.stroke(); break;
    case id === 'bat' || id === 'nailbat': g.strokeStyle = '#b08850'; g.lineWidth = 4; g.beginPath(); g.moveTo(5, 19); g.lineTo(19, 5); g.stroke(); if (id === 'nailbat') { px(15, 5, 2, 2, '#ccc'); px(18, 8, 2, 2, '#ccc'); px(13, 9, 2, 2, '#ccc'); } break;
    case id === 'knife': px(10, 3, 4, 12, '#d0d4d8'); px(10, 15, 4, 6, '#3a2a1a'); break;
    case id === 'baton': px(11, 3, 3, 18, '#2a2a2a'); px(11, 15, 3, 6, '#555'); break;
    case id === 'axe': px(11, 4, 3, 17, '#8a5a2a'); px(5, 4, 9, 6, '#c0302a'); break;
    case id === 'pistol': px(4, 8, 14, 5, '#3a3a3a'); px(5, 12, 5, 8, '#2a2a2a'); break;
    case id === 'shotgun' || id === 'rifle': px(2, 9, 20, 3, '#2a2a2a'); px(14, 11, 7, 5, id === 'rifle' ? '#3a4a2a' : '#6a4a2a'); px(9, 12, 3, 5, '#2a2a2a'); break;
    case id === 'molotov': px(9, 8, 6, 13, '#4a7a3a'); px(10, 3, 4, 5, '#e0d0b0'); px(11, 1, 2, 3, '#ff8a1c'); break;
    case cat === 'ammo': for (let k = 0; k < 3; k++) { px(5 + k * 5, 7, 4, 12, '#c8a040'); px(5 + k * 5, 5, 4, 3, '#8a6a3a'); } break;
    case id === 'helmet': g.fillStyle = '#4a5a3a'; g.beginPath(); g.arc(12, 14, 9, Math.PI, 0); g.fill(); px(3, 14, 18, 3, '#3a4a2a'); break;
    case id === 'mask': px(6, 9, 12, 8, '#e0e8e8'); px(4, 11, 2, 2, '#888'); px(18, 11, 2, 2, '#888'); break;
    case cat === 'armor': px(6, 5, 12, 15, id === 'coat' ? '#3a4a6a' : id === 'bulletproof' ? '#2a3a2a' : id === 'scrap_armor' ? '#7a7a72' : '#3a3a40'); px(9, 5, 6, 3, '#0005'); break;
    case id === 'fuel_can': px(5, 6, 14, 15, '#b0302a'); px(14, 3, 4, 4, '#777'); px(7, 10, 10, 2, '#0004'); break;
    case cat === 'part': g.fillStyle = '#7a7a7a'; g.beginPath(); g.arc(12, 12, 8, 0, Math.PI * 2); g.fill(); g.fillStyle = '#3a3a3a'; g.beginPath(); g.arc(12, 12, 3, 0, Math.PI * 2); g.fill(); break;
    case id === 'toolkit': px(4, 9, 16, 11, '#b0302a'); px(9, 6, 6, 3, '#555'); px(4, 13, 16, 1, '#0005'); break;
    case id === 'bag': px(6, 6, 12, 15, '#5a6a3a'); px(8, 3, 8, 4, '#3a4a2a'); px(8, 12, 8, 4, '#4a5a2a'); break;
    case id === 'flashlight': px(5, 10, 12, 5, '#333'); px(16, 9, 4, 7, '#e8e0a0'); break;
    case id === 'radio': px(7, 6, 10, 15, '#2a2a2a'); px(13, 2, 2, 5, '#555'); px(9, 9, 6, 4, '#6a8a6a'); break;
    case id === 'sleeping_bag': px(3, 9, 18, 9, '#3a5a8a'); px(3, 9, 5, 9, '#2a4a7a'); break;
    case id === 'base_kit': px(4, 8, 16, 12, '#6a5a3a'); px(4, 8, 16, 3, '#8a7a4a'); break;
    case id === 'cloth': px(5, 7, 14, 11, '#a09a8a'); px(5, 10, 14, 1, '#7a7468'); break;
    case id === 'tape': g.fillStyle = '#9aa0a8'; g.beginPath(); g.arc(12, 12, 8, 0, Math.PI * 2); g.fill(); g.fillStyle = '#20242a'; g.beginPath(); g.arc(12, 12, 4, 0, Math.PI * 2); g.fill(); break;
    case id === 'nails': for (let k = 0; k < 4; k++) px(6 + k * 4, 5, 2, 14, '#bbb'); break;
    case id === 'scrap': px(4, 9, 9, 8, '#7a6a5a'); px(11, 6, 9, 8, '#8a8070'); break;
    case id === 'bottle': px(9, 9, 6, 12, '#6a9a6a'); px(10, 4, 4, 5, '#6a9a6a'); break;
    case id === 'electronics': px(5, 7, 14, 10, '#2a6a3a'); px(8, 9, 3, 3, '#ccc'); px(13, 11, 3, 3, '#d0a030'); break;
    case id === 'purify': for (let k = 0; k < 3; k++) { g.fillStyle = '#e8e8f8'; g.beginPath(); g.arc(7 + k * 5, 12 + (k % 2) * 3, 3, 0, Math.PI * 2); g.fill(); } break;
    default: px(6, 6, 12, 12, '#8a8a7a');
  }
  u = c.toDataURL();
  cache.set(id, u);
  return u;
}
