// 시험 실행(--smoke-test) 결과 검사: 위젯 표시, 마이크 대기, 제어판, 서버, 호출 시 홀로그램 전환
// 사용법: node scripts/check-smoke.mjs <결과 파일>
import { readFileSync } from 'node:fs';
const text = readFileSync(process.argv[2], 'utf8');
const get = (tag) => { const l = text.split(/\r?\n/).find((x) => x.startsWith(tag + ' ')); return l ? JSON.parse(l.slice(tag.length + 1)) : null; };
const r = get('SMOKE_RESULT');
const w = get('SMOKE_WAKE');
const z = get('SMOKE_RESUME');
const wantResume = !!process.env.JARVIS_SMOKE_RESUME;
const checks = [
  ['결과 출력', !!r],
  ['작은 로고 위젯 표시', r?.overlayVisible === true],
  ['위젯 크기 180', r?.overlayBounds?.width === 180],
  ['호출어 대기 상태', r?.engineState?.state === 'standby'],
  ['마이크 켜짐', r?.engineState?.mic === true],
  ['제어판 표시', typeof r?.panelTitle === 'string' && r.panelTitle.startsWith('J.A.R.V.I.S')],
  ['서버 버전', !!r?.health?.version],
  ['iPhone 서버 실행', r?.health?.mobile === true],
  ['호출 시 홀로그램 전환', !process.env.JARVIS_SMOKE_WAKE || (w?.mode === 'hologram' && w?.bounds?.width > 180)],
  ['화면 잠금 해제 → 마이크 다시 켬', !wantResume || z?.unlock === true],
  ['절전 해제 → 마이크 다시 켬', !wantResume || z?.resume === true],
  ['다시 준비 뒤 마이크 켜짐', !wantResume || (z?.resumeCount === 2 && z?.engineState?.mic === true)],
];
let fail = 0;
for (const [name, ok] of checks) { console.log(`${ok ? '통과' : '실패'}  ${name}`); if (!ok) fail++; }
if (!r) console.log('--- 출력 ---\n' + text.slice(-3000));
if (r?.overlayDiag) console.log(`시작 시간: 위젯 준비 ${r.overlayDiag.readyMs}ms, 호출어 대기 ${r.overlayDiag.standbyMs}ms`);
console.log(JSON.stringify({ result: r, wake: w, resume: z }));
process.exit(fail ? 1 : 0);
