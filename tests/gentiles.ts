// 테스트 보조: 시드로 지도를 생성해 타일 배열을 파일로 저장 (별도 프로세스에서 실행해 테스트 프로세스의 이벤트 루프를 막지 않기 위함)
// 사용: node dist/tests/gentiles.js <seed> <out.bin>
import fs from 'node:fs';
import { generateMap } from '../server/world/gen';
const [seed, out] = [Number(process.argv[2]), process.argv[3]];
fs.writeFileSync(out, generateMap(seed).tiles);
