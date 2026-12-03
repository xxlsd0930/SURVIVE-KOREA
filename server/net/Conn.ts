// 연결별 상태 (NetworkManager 가 관리)
import type { WebSocket } from 'ws';
import type { Profile, S2C } from '../../shared/protocol';
import type { Room } from '../match/Room';
import { netBytes } from '../match/TickStats';

let nextConnId = 1;

export class Conn {
  readonly id = nextConnId++;
  profile: Profile | null = null;
  room: Room | null = null;
  rtt = 0; // ms (ws ping/pong 측정)
  pingSentAt = 0;
  alive = true;
  // 초당 메시지 수 제한
  private winStart = Date.now();
  private winCount = 0;
  dropped = 0;
  // act(행동) 제한: 초당 20개, 같은 rid 재전송 무시
  private actWinStart = Date.now();
  private actWinCount = 0;
  private recentRids: number[] = [];
  private recentRidSet = new Set<number>();

  constructor(public ws: WebSocket, public ip: string) {}

  bytesOut = 0; bytesIn = 0;
  send(msg: S2C) {
    if (this.ws.readyState !== 1) return;
    const data = JSON.stringify(msg);
    const n = Buffer.byteLength(data);
    this.bytesOut += n; netBytes.out += n; netBytes.msgsOut++;
    this.ws.send(data);
  }

  /** 초당 limit 개를 넘으면 false (해당 메시지 무시) */
  allowMessage(limit: number): boolean {
    const now = Date.now();
    if (now - this.winStart >= 1000) { this.winStart = now; this.winCount = 0; }
    this.winCount++;
    if (this.winCount > limit) { this.dropped++; return false; }
    return true;
  }

  /** act 허용 여부: 초당 limit 초과 또는 이미 받은 rid 면 false */
  allowAct(rid: number, limit = 20): 'ok' | 'rate' | 'dup' {
    if (this.recentRidSet.has(rid)) return 'dup';
    const now = Date.now();
    if (now - this.actWinStart >= 1000) { this.actWinStart = now; this.actWinCount = 0; }
    if (++this.actWinCount > limit) return 'rate';
    this.recentRids.push(rid); this.recentRidSet.add(rid);
    if (this.recentRids.length > 256) this.recentRidSet.delete(this.recentRids.shift()!);
    return 'ok';
  }

  close(code = 1000, reason = '') {
    try { this.ws.close(code, reason); } catch { /* ignore */ }
  }
}
