// Web Audio 합성 효과음 — 임시 에셋 (외부 음원 없음, 라이선스 문제 없음)
import { loadSettings } from './store';

type Kind = string;
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
/** 재난 경보음 전용 출력 (효과음 음량과 별도) */
let alertOut: GainNode | null = null;
let engineOsc: OscillatorNode | null = null, engineGain: GainNode | null = null, engineOsc2: OscillatorNode | null = null;
let vol = loadSettings().volume;
let alertVol = loadSettings().alertVolume;
setInterval(() => { const s = loadSettings(); vol = s.volume; alertVol = s.alertVolume; if (master) master.gain.value = vol; if (alertOut) alertOut.gain.value = alertVol; }, 1000);

function ac(): AudioContext | null {
  if (ctx) return ctx;
  try {
    ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    master = ctx.createGain(); master.gain.value = vol; master.connect(ctx.destination);
    alertOut = ctx.createGain(); alertOut.gain.value = alertVol; alertOut.connect(ctx.destination);
  } catch { ctx = null; }
  return ctx;
}
// 브라우저 자동재생 정책: 첫 입력 때 깨운다
window.addEventListener('pointerdown', () => { ac()?.resume(); }, { once: false });
window.addEventListener('keydown', () => { ac()?.resume(); }, { once: false });

function tone(freq: number, dur: number, type: OscillatorType = 'sine', gain = 0.2, slide = 0, delay = 0, out?: GainNode | null) {
  const c = ac(); if (!c || !master) return;
  const t0 = c.currentTime + delay;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(gain, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(out || master); o.start(t0); o.stop(t0 + dur + 0.02);
}
function noise(dur: number, gain = 0.2, hp = 800, delay = 0, lp = 8000) {
  const c = ac(); if (!c || !master) return;
  const t0 = c.currentTime + delay;
  const n = Math.floor(c.sampleRate * dur);
  const buf = c.createBuffer(1, n, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hp;
  const f2 = c.createBiquadFilter(); f2.type = 'lowpass'; f2.frequency.value = lp;
  const g = c.createGain(); g.gain.value = gain;
  src.connect(f); f.connect(f2); f2.connect(g); g.connect(master); src.start(t0);
}

export const sfx = {
  play(kind: Kind, v = 1) {
    if (v <= 0) return;
    if (vol <= 0 && kind !== 'alert' && kind !== 'alertSoft') return;
    switch (kind) {
      case 'loot': noise(0.08, 0.18 * v, 1500); tone(660, 0.08, 'triangle', 0.08 * v, 0, 0.04); break;
      case 'open': noise(0.12, 0.12 * v, 400, 0, 2500); tone(180, 0.1, 'square', 0.04 * v); break;
      case 'trunk': tone(120, 0.15, 'square', 0.08 * v, -40); noise(0.1, 0.1 * v, 300, 0.08, 2000); break;
      case 'eat': for (let i = 0; i < 3; i++) noise(0.05, 0.14 * v, 1200, i * 0.11, 4000); break;
      case 'drink': for (let i = 0; i < 4; i++) tone(320 + i * 40, 0.07, 'sine', 0.1 * v, 120, i * 0.09); break;
      case 'heal': tone(520, 0.12, 'triangle', 0.1 * v, 200); tone(780, 0.14, 'triangle', 0.08 * v, 0, 0.1); break;
      case 'special': [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.16, 'triangle', 0.12 * v, 0, i * 0.08)); break;
      case 'craft': noise(0.06, 0.15 * v, 2000); noise(0.06, 0.15 * v, 2000, 0.12); tone(880, 0.15, 'triangle', 0.1 * v, 0, 0.24); break;
      case 'repair': for (let i = 0; i < 4; i++) { noise(0.04, 0.2 * v, 2500, i * 0.12); tone(1200, 0.03, 'square', 0.04 * v, 0, i * 0.12); } break;
      case 'refuel': noise(0.6, 0.08 * v, 200, 0, 1200); tone(140, 0.6, 'sine', 0.04 * v, 60); break;
      case 'levelup': [392, 523, 659, 784].forEach((f, i) => tone(f, 0.18, 'square', 0.07 * v, 0, i * 0.09)); break;
      case 'horn': tone(392, 0.45, 'sawtooth', 0.1 * v); tone(494, 0.45, 'sawtooth', 0.08 * v); break;
      case 'crash': noise(0.35, 0.35 * v, 60, 0, 3000); tone(90, 0.3, 'square', 0.12 * v, -50); break;
      case 'hit': noise(0.07, 0.25 * v, 300, 0, 2500); tone(140, 0.08, 'square', 0.1 * v, -60); break;
      case 'swing': noise(0.12, 0.08 * v, 1800, 0, 6000); break;
      case 'enter': tone(200, 0.08, 'square', 0.06 * v); tone(90, 0.35, 'sawtooth', 0.05 * v, 40, 0.1); break;
      case 'exit': tone(180, 0.08, 'square', 0.06 * v); break;
      case 'death': tone(220, 0.9, 'sawtooth', 0.12 * v, -150); noise(0.5, 0.1 * v, 100, 0.1, 1200); break;
      case 'error': tone(160, 0.12, 'square', 0.05 * v); break;
      case 'step': noise(0.03, 0.03 * v, 800, 0, 2500); break;
      // Phase 3 재난: 경보음은 '재난 경보' 음량, 천둥은 효과음 음량
      case 'npcHit': noise(0.06, 0.22 * v, 400, 0, 2200); tone(110, 0.08, 'square', 0.08 * v, -40); break;
      case 'npcDie': tone(150, 0.5, 'sawtooth', 0.07 * v, -80); noise(0.25, 0.08 * v, 150, 0.05, 900); break;
      case 'bite': noise(0.1, 0.25 * v, 900, 0, 3000); tone(90, 0.12, 'square', 0.08 * v, -30); break;
      case 'shot': noise(0.18, 0.45 * v, 150, 0, 7000); tone(70, 0.15, 'square', 0.1 * v, -40); break;
      case 'thunder': noise(1.2, 0.3 * v, 40, 0, 600); noise(0.25, 0.2 * v, 200, 0, 3000); break;
      case 'alert': { const a = alertVol; if (a <= 0) break; for (let i = 0; i < 3; i++) { tone(880, 0.22, 'square', 0.09, 0, i * 0.5, alertOut); tone(660, 0.22, 'square', 0.09, 0, i * 0.5 + 0.25, alertOut); } break; }
      case 'alertSoft': { const a = alertVol; if (a <= 0) break; tone(740, 0.25, 'sine', 0.1, 0, 0, alertOut); tone(988, 0.3, 'sine', 0.08, 0, 0.22, alertOut); break; }
    }
  },
  /** 엔진음: 운전 중 속도 비례 (0이면 정지) */
  engine(speed: number, on: boolean) {
    const c = ac(); if (!c || !master) return;
    if (!on || vol <= 0) {
      if (engineGain) { engineGain.gain.setTargetAtTime(0.0001, c.currentTime, 0.1); }
      return;
    }
    if (!engineOsc) {
      engineOsc = c.createOscillator(); engineOsc.type = 'sawtooth';
      engineOsc2 = c.createOscillator(); engineOsc2.type = 'square';
      engineGain = c.createGain(); engineGain.gain.value = 0.0001;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600;
      engineOsc.connect(lp); engineOsc2.connect(lp); lp.connect(engineGain); engineGain.connect(master);
      engineOsc.start(); engineOsc2.start();
    }
    const f = 45 + Math.abs(speed) * 9;
    engineOsc.frequency.setTargetAtTime(f, c.currentTime, 0.08);
    engineOsc2!.frequency.setTargetAtTime(f * 0.5, c.currentTime, 0.08);
    engineGain!.gain.setTargetAtTime(0.035, c.currentTime, 0.1);
  },
};
