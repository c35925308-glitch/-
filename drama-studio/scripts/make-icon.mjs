// 프로그램 아이콘 만들기 (SVG → PNG → ICO). 무료 라이브러리만 사용.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import pngToIco from 'png-to-ico';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b1a3d"/><stop offset="1" stop-color="#03060e"/></linearGradient>
    <linearGradient id="bl" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2f7bff"/><stop offset="1" stop-color="#34d4ff"/></linearGradient>
  </defs>
  <rect x="8" y="8" width="240" height="240" rx="52" fill="url(#bg)" stroke="#2f7bff" stroke-width="6"/>
  <g transform="translate(40 58)">
    <rect x="0" y="44" width="176" height="110" rx="14" fill="#0d1a36" stroke="url(#bl)" stroke-width="8"/>
    <path d="M4 40 L172 8 L176 30 L8 62 Z" fill="url(#bl)"/>
    <path d="M38 33 L58 52 M84 24 L104 43 M130 15 L150 34" stroke="#03060e" stroke-width="10"/>
    <path d="M70 72 L70 132 L124 102 Z" fill="#ffffff"/>
  </g>
</svg>`;

const dir = join(process.cwd(), 'assets');
mkdirSync(dir, { recursive: true });
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map((s) => Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: s } }).render().asPng()));
writeFileSync(join(dir, 'icon.png'), pngs[pngs.length - 1]);
writeFileSync(join(dir, 'icon.svg'), svg);
writeFileSync(join(dir, 'icon.ico'), await pngToIco(pngs));
console.log('아이콘 생성: assets/icon.png, assets/icon.ico');
