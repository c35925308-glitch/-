// ASTRA DRAMA STUDIO 아이콘 생성 (SVG → PNG/ICO, Node 전용)
import { Resvg } from '@resvg/resvg-js';
import pngToIco from 'png-to-ico';
import { mkdirSync, writeFileSync } from 'node:fs';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b2433"/><stop offset="1" stop-color="#0b0f16"/></linearGradient>
<linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd36b"/><stop offset="1" stop-color="#f09a1a"/></linearGradient></defs>
<rect x="8" y="8" width="240" height="240" rx="52" fill="url(#g)"/>
<g transform="rotate(-12 60 92)"><rect x="40" y="62" width="176" height="34" rx="6" fill="url(#a)"/>
<path d="M62 62 l22 34 h22 l-22 -34z M106 62 l22 34 h22 l-22 -34z M150 62 l22 34 h22 l-22 -34z" fill="#1b2433"/></g>
<rect x="40" y="104" width="176" height="110" rx="10" fill="url(#a)"/>
<path d="M112 130 v58 l50 -29z" fill="#1b2433"/>
</svg>`;
mkdirSync('assets/studio', { recursive: true });
const r = (w) => new Resvg(svg, { fitTo: { mode: 'width', value: w } }).render().asPng();
writeFileSync('assets/studio/STUDIO_ICON.svg', svg);
writeFileSync('assets/studio/STUDIO_ICON_256.png', r(256));
writeFileSync('assets/studio/STUDIO_ICON.ico', await pngToIco([256, 128, 64, 48, 32, 24, 16].map(r)));
console.log('아이콘 생성: assets/studio/');
