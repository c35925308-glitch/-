// 필요한 무료·오픈소스 모델과 도구를 내려받습니다 (Python 사용 안 함).
//   node --experimental-strip-types scripts/download-models.mts [--whisper small|base|medium|large-v3-turbo] [--no-mt] [--tools]
//   --tools : (Windows) FFmpeg 와 whisper.cpp 실행 파일도 tools 폴더에 설치
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';

const root = process.env.ASTRA_ROOT ?? process.cwd();
const models = join(root, 'models'); const tools = join(root, 'tools');
mkdirSync(models, { recursive: true }); mkdirSync(tools, { recursive: true });
const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
const has = (k: string) => process.argv.includes(k);
const isWin = process.platform === 'win32';

async function download(url: string, out: string, label: string) {
  if (existsSync(out) && statSync(out).size > 1000) { console.log(`✔ 이미 있음: ${label}`); return; }
  console.log(`↓ ${label}\n  ${url}`);
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok || !r.body) throw new Error(`${label} 다운로드 실패: HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length') ?? 0); let got = 0; let last = 0;
  const tmp = `${out}.part`;
  const body = Readable.fromWeb(r.body as never);
  body.on('data', (c: Buffer) => { got += c.length; const now = Date.now(); if (now - last > 1000) { last = now; process.stdout.write(`\r  ${(got / 1e6).toFixed(1)}MB${total ? ` / ${(total / 1e6).toFixed(1)}MB (${Math.round((got / total) * 100)}%)` : ''}   `); } });
  await pipeline(body, createWriteStream(tmp));
  renameSync(tmp, out);
  console.log(`\r  완료 ${(got / 1e6).toFixed(1)}MB                    `);
}

function unzip(zip: string, dest: string) {
  rmSync(dest, { recursive: true, force: true }); mkdirSync(dest, { recursive: true });
  const r = isWin
    ? spawnSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${dest}' -Force`], { stdio: 'inherit' })
    : spawnSync('unzip', ['-q', '-o', zip, '-d', dest], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`압축 해제 실패: ${zip}`);
}
function findFile(dir: string, name: string): string | null {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; } else if (e.name.toLowerCase() === name.toLowerCase()) return p;
  }
  return null;
}

async function main() {
  const failures: string[] = [];
  const step = async (label: string, fn: () => Promise<void>) => { try { await fn(); } catch (e) { console.error(`✖ ${label}: ${(e as Error).message}`); failures.push(label); } };

  // 1) 얼굴 검출 YuNet (MIT) - 말풍선 화자 추적
  await step('YuNet 얼굴 모델', async () => {
    await download('https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx', join(models, 'face_detection_yunet_2023mar.onnx'), 'YuNet 얼굴 검출 모델 (MIT, 약 0.2MB)');
    await download('https://huggingface.co/opencv/face_detection_yunet/resolve/main/LICENSE', join(models, 'YUNET_LICENSE.txt'), 'YuNet 라이선스');
  });

  // 2) whisper.cpp 음성 인식 모델 (MIT)
  const size = arg('--whisper') ?? 'small';
  const wfile = `ggml-${size}.bin`;
  await step('whisper 모델', () => download(`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${wfile}`, join(models, wfile), `whisper.cpp ${size} 모델 (MIT)`));

  // 3) 오프라인 번역 m2m100 (MIT) - Ollama 가 없을 때 사용
  if (!has('--no-mt')) {
    await step('오프라인 번역 모델', async () => {
      console.log('↓ 오프라인 번역 모델 Xenova/m2m100_418M (MIT, 약 600MB) - 처음 한 번만');
      const { loadOnnxTranslator } = await import('../lib/engine/translate.ts');
      const tr = await loadOnnxTranslator(true);
      if (!tr) throw new Error('번역 모델을 불러오지 못했습니다');
      console.log('✔ 오프라인 번역 모델 준비됨');
    });
  }

  // 4) Windows 실행 도구 (FFmpeg full + whisper.cpp)
  if (has('--tools')) {
    if (!isWin) console.log('※ --tools 는 Windows 전용입니다. Linux/Mac 은 패키지 관리자로 ffmpeg 와 whisper.cpp 를 설치하세요.');
    else {
      await step('FFmpeg', async () => {
        if (existsSync(join(tools, 'ffmpeg', 'bin', 'ffmpeg.exe'))) { console.log('✔ 이미 있음: FFmpeg'); return; }
        const zip = join(tools, 'ffmpeg.zip');
        // BtbN GPL 빌드: libass(말풍선) · NVENC/QSV/AMF(GPU) 포함
        await download('https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip', zip, 'FFmpeg (GPL, libass·GPU 인코더 포함)');
        const tmp = join(tools, '_ffmpeg'); unzip(zip, tmp);
        const exe = findFile(tmp, 'ffmpeg.exe'); if (!exe) throw new Error('ffmpeg.exe 를 찾지 못했습니다');
        rmSync(join(tools, 'ffmpeg'), { recursive: true, force: true });
        mkdirSync(join(tools, 'ffmpeg'), { recursive: true });
        cpSync(dirname(exe), join(tools, 'ffmpeg', 'bin'), { recursive: true });
        rmSync(tmp, { recursive: true, force: true }); rmSync(zip, { force: true });
        console.log('✔ FFmpeg 설치됨');
      });
      await step('whisper.cpp', async () => {
        if (existsSync(join(tools, 'whisper', 'whisper-cli.exe'))) { console.log('✔ 이미 있음: whisper.cpp'); return; }
        const zip = join(tools, 'whisper.zip');
        await download('https://github.com/ggml-org/whisper.cpp/releases/latest/download/whisper-bin-x64.zip', zip, 'whisper.cpp Windows 실행 파일 (MIT)');
        const tmp = join(tools, '_whisper'); unzip(zip, tmp);
        const exe = findFile(tmp, 'whisper-cli.exe'); if (!exe) throw new Error('whisper-cli.exe 를 찾지 못했습니다');
        rmSync(join(tools, 'whisper'), { recursive: true, force: true });
        cpSync(dirname(exe), join(tools, 'whisper'), { recursive: true });
        rmSync(tmp, { recursive: true, force: true }); rmSync(zip, { force: true });
        console.log('✔ whisper.cpp 설치됨');
      });
    }
  }

  writeFileSync(join(models, 'MODELS_KR.txt'), [
    'ASTRA GLOBAL SHORTS 가 사용하는 무료·오픈소스 모델',
    '- face_detection_yunet_2023mar.onnx : OpenCV YuNet 얼굴 검출 (MIT) https://huggingface.co/opencv/face_detection_yunet',
    `- ${wfile} : whisper.cpp 음성 인식 (MIT) https://huggingface.co/ggerganov/whisper.cpp`,
    '- hf/Xenova/m2m100_418M : 오프라인 번역 (MIT) https://huggingface.co/Xenova/m2m100_418M',
    '더 정확한 대사 인식: npm run models -- --whisper medium  (또는 large-v3-turbo)',
  ].join('\n'));
  if (failures.length) { console.error(`\n일부 실패: ${failures.join(', ')} → 인터넷 연결을 확인하고 다시 실행하세요.`); process.exit(1); }
  console.log('\n모든 모델이 준비되었습니다.');
}
main();
