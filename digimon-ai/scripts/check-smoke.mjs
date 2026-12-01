// 자체 시험 결과(smoke.json) 확인: 실패 항목이 있으면 종료 코드 1
import { readFileSync, existsSync } from 'node:fs';
const file = process.argv[2] || 'smoke.json';
if (!existsSync(file)) { console.error('자체 시험 결과 파일이 없습니다: ' + file); process.exit(1); }
const s = JSON.parse(readFileSync(file, 'utf8'));
let failed = 0;
for (const [k, v] of Object.entries(s)) {
  if (v && typeof v === 'object' && 'ok' in v) {
    console.log(`${v.ok ? 'PASS' : 'FAIL'}  ${k}  ${JSON.stringify(v.detail ?? '').slice(0, 120)}`);
    if (!v.ok) failed++;
  }
}
if (s.fatal) { console.error('치명적 오류:', s.fatal); failed++; }
console.log(failed ? `실패 ${failed}개` : `모두 통과 (분석 1회 ${s.analyzeMs}ms)`);
process.exit(failed ? 1 : 0);
