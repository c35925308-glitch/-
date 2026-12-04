// iPhone 홈 화면 앱 시작 화면(apple-touch-startup-image) 생성 + index.html 링크 갱신 (Node 전용)
// iOS는 manifest의 background_color를 쓰지 않고, 기기 크기에 맞는 시작 이미지가 없으면 흰 화면을 보여 준다.
// 사용법: node scripts/generate-splash.mjs [--color #38bdf8]
import { build } from 'esbuild';
import { Resvg } from '@resvg/resvg-js';
import { PNG } from 'pngjs';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const color = process.argv.includes('--color') ? process.argv[process.argv.indexOf('--color') + 1] : '#38bdf8';
// CSS 크기(pt) × 배율 — 최근 iPhone과 SE
export const DEVICES = [
  [440, 956, 3], // 16 Pro Max
  [402, 874, 3], // 16 Pro
  [430, 932, 3], // 14 Pro Max, 15 Plus/Pro Max, 16 Plus
  [393, 852, 3], // 14 Pro, 15, 15 Pro, 16
  [428, 926, 3], // 12/13 Pro Max, 14 Plus
  [390, 844, 3], // 12, 13, 14
  [375, 812, 3], // X, XS, 11 Pro, 12/13 mini
  [414, 896, 3], // XS Max, 11 Pro Max
  [414, 896, 2], // XR, 11
  [375, 667, 2], // SE 2·3세대, 8
];

const tmp = join('node_modules', '.cache', 'jarvis-splash-logo.mjs');
mkdirSync(join('node_modules', '.cache'), { recursive: true });
await build({ entryPoints: ['src/shared/logo.ts'], outfile: tmp, bundle: true, format: 'esm', platform: 'node', logLevel: 'error' });
const { jarvisLogoSvg } = await import(pathToFileURL(join(process.cwd(), tmp)).href + '?t=' + Date.now());
const emblem = jarvisLogoSvg({ color, withText: true }).replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const vb = /viewBox="([^"]+)"/.exec(jarvisLogoSvg({ color, withText: true }))[1].split(/\s+/).map(Number);

const dir = join('src', 'renderer', 'public', 'icons', 'splash');
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const links = [];
for (const [w, h, r] of DEVICES) {
  for (const orient of ['portrait', 'landscape']) {
    const [pw, ph] = orient === 'portrait' ? [w * r, h * r] : [h * r, w * r];
    // 로고는 짧은 변의 32% 크기로 가운데
    const size = Math.min(pw, ph) * 0.32, scale = size / vb[2];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}" viewBox="0 0 ${pw} ${ph}"><rect width="100%" height="100%" fill="#020617"/><g transform="translate(${(pw - size) / 2} ${(ph - vb[3] * scale) / 2}) scale(${scale})">${emblem}</g></svg>`;
    const name = `splash-${pw}x${ph}.png`;
    // 색 단계를 줄여(채널당 32단계) 파일 크기를 작게: 잠깐 보이는 화면이라 차이가 거의 없음
    const img = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' } }).render();
    const png = new PNG({ width: img.width, height: img.height, colorType: 2 });
    const px = img.pixels;
    for (let i = 0, j = 0; i < px.length; i += 4, j += 4) { for (let c = 0; c < 3; c++) png.data[j + c] = Math.min(255, Math.round(px[i + c] / 8) * 8); png.data[j + 3] = 255; }
    writeFileSync(join(dir, name), PNG.sync.write(png, { colorType: 2, deflateLevel: 9 }));
    links.push(`  <link rel="apple-touch-startup-image" media="screen and (device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${r}) and (orientation: ${orient})" href="./icons/splash/${name}" />`);
  }
}
rmSync(tmp, { force: true });

// index.html의 표시 구간을 새 링크로 바꿈
const html = join('src', 'renderer', 'index.html');
const start = '  <!-- 시작 화면 (scripts/generate-splash.mjs가 만듦) -->', end = '  <!-- /시작 화면 -->';
let s = readFileSync(html, 'utf8');
const block = [start, ...links, end].join('\n');
if (s.includes(start)) s = s.slice(0, s.indexOf(start)) + block + s.slice(s.indexOf(end) + end.length);
else s = s.replace('</head>', block + '\n</head>');
writeFileSync(html, s);
console.log(`시작 화면 ${links.length}개 생성`);
