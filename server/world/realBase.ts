// 실제 지리 데이터 전처리 결과(data/processed/world) 로더.
// Phase 2부터 기본값: data/processed/world 가 있으면 실제 지리 데이터 기반 지도를 쓴다.
// SK_REAL_MAP=0 이면 기존 절차 생성(Phase 1 방식). 처리 결과가 없으면 자동으로 절차 생성으로 폴백.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { WORLD_W as W, WORLD_H as H, CHUNK, CHUNKS_X, CHUNKS_Y } from '../../shared/constants';

/** provenance 비트 — 타일 출처 (여러 비트 가능) */
export const PROV = { OSM: 1, NE: 2, SGIS: 4, GENERATED: 8 } as const;

export interface RealBase {
  dir: string; meta: any;
  tiles: Uint8Array; prov: Uint8Array; urban: Uint8Array; roadcls: Uint8Array; elev: Uint8Array;
}

/** 실제 지도 모드면 processed 디렉터리 경로 반환 (SK_PROCESSED_DIR 로 덮어쓰기 가능). SK_REAL_MAP=0 → null(절차 생성) */
export function realMapDir(root: string): string | null {
  if (process.env.SK_REAL_MAP === '0') return null;
  const dir = process.env.SK_PROCESSED_DIR || path.join(root, 'data/processed');
  return fs.existsSync(path.join(dir, 'world/chunks.bin.gz')) ? dir : null;
}

export function loadRealBase(dir: string): RealBase {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'world/meta.json'), 'utf8'));
  if (meta.worldW !== W || meta.worldH !== H || meta.chunk !== CHUNK) throw new Error(`processed 월드 크기 불일치: ${meta.worldW}x${meta.worldH} (현재 ${W}x${H}) — 파이프라인을 다시 실행하세요`);
  const b = zlib.gunzipSync(fs.readFileSync(path.join(dir, 'world/chunks.bin.gz')));
  if (b.toString('latin1', 0, 4) !== 'SKWC') throw new Error('chunks.bin 형식 오류');
  const PER = CHUNK * CHUNK, LAYERS = 5;
  const arrs = Array.from({ length: LAYERS }, () => new Uint8Array(W * H));
  for (let cy = 0; cy < CHUNKS_Y; cy++) for (let cx = 0; cx < CHUNKS_X; cx++) {
    const base = 16 + (cy * CHUNKS_X + cx) * PER * LAYERS;
    for (let L = 0; L < LAYERS; L++) for (let y = 0; y < CHUNK; y++) {
      const row = (cy * CHUNK + y) * W + cx * CHUNK;
      arrs[L].set(b.subarray(base + L * PER + y * CHUNK, base + L * PER + y * CHUNK + CHUNK), row);
    }
  }
  return { dir, meta, tiles: arrs[0], prov: arrs[1], urban: arrs[2], roadcls: arrs[3], elev: arrs[4] };
}
