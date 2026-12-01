// 자비스 목소리 비교 파일 만들기: 같은 문장을 방식별로 WAV로 저장하고 길이·피치·음색 수치를 출력
// 사용법: node scripts/tts-compare.mjs [저장 폴더] ["문장"]
//   Windows: 설치된 Windows 음성(SAPI)으로 합성, Linux: espeak-ng로 합성
// 결과 파일은 이 PC에만 저장됩니다 (외부 전송 없음).
import { build } from 'esbuild';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const outDir = resolve(process.argv[2] ?? 'tts-compare');
const text = process.argv[3] ?? '안녕하세요. 저는 자비스입니다. 오늘 오후 세 시에 회의가 있고, 내일은 비가 올 예정입니다.';

mkdirSync(join('node_modules', '.cache'), { recursive: true });
const lib = join('node_modules', '.cache', 'tts-compare-lib.mjs');
await build({
  stdin: { contents: "export * from './src/server/tts'; export * from './src/shared/settings'; export * from './src/shared/wav'; export * from './src/shared/pitch';", resolveDir: process.cwd(), loader: 'ts' },
  outfile: lib, bundle: true, format: 'esm', platform: 'node', logLevel: 'error', packages: 'external',
});
const K = await import(pathToFileURL(join(process.cwd(), lib)).href);

const tts = new K.TtsEngine();
const voices = await tts.listVoices();
console.log('설치된 한국어 음성:', voices.filter((v) => v.culture.toLowerCase().startsWith('ko')).map((v) => `${v.name}(${v.gender})`).join(', ') || '없음');
const engine = voices.some((v) => v.engine === 'sapi' && v.culture.toLowerCase().startsWith('ko')) ? 'sapi' : 'espeak';
console.log('자동 선택 음성:', K.chooseVoice(voices, engine)?.name ?? '없음');

const f0 = (a) => {
  const win = Math.round(a.sampleRate * 0.04), fs = [];
  for (let s = 0; s + win < a.samples.length; s += win) { const p = K.estimatePeriod(a.samples, s, win, a.sampleRate); if (p) fs.push(a.sampleRate / p); }
  fs.sort((x, y) => x - y);
  return fs.length ? Math.round(fs[fs.length >> 1]) : 0;
};
const variants = [
  ['1-원래음성', { pitchPreset: 'natural', pitchMethod: 'resample' }],
  ['2-중저음-굵게(기존 리샘플링)', { pitchPreset: 'deep', pitchMethod: 'resample' }],
  ['3-중저음-또렷하게(PSOLA)', { pitchPreset: 'deep', pitchMethod: 'psola' }],
  ['4-조금낮게-굵게', { pitchPreset: 'low', pitchMethod: 'resample' }],
  ['5-조금낮게-또렷하게', { pitchPreset: 'low', pitchMethod: 'psola' }],
];
mkdirSync(outDir, { recursive: true });
const rows = [];
for (const [name, v] of variants) {
  const t0 = Date.now();
  const r = await tts.synthesize(text, { ...K.DEFAULT_SETTINGS.voice, ttsEngine: engine, ...v });
  if (!r) { console.log('합성 불가 (한국어 음성 없음)'); process.exit(1); }
  const a = K.decodeWav(r.wav);
  writeFileSync(join(outDir, name + '.wav'), r.wav);
  rows.push({ 파일: name + '.wav', '길이(초)': (a.samples.length / a.sampleRate).toFixed(2), '기본 주파수(Hz)': f0(a), '스펙트럼 중심(Hz)': Math.round(K.spectralCentroid(a.samples.subarray(0, a.sampleRate * 3), a.sampleRate)), '처리 ms': Date.now() - t0 });
}
console.table(rows);
console.log('저장 위치:', outDir, '\n원래 음성과 길이가 비슷하고, 기본 주파수는 낮고, 스펙트럼 중심(음색)이 원래와 가까울수록 "또렷한 중저음"입니다.');
rmSync(lib, { force: true });
