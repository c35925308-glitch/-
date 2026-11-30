// J.A.R.V.I.S 로고 SVG 생성기
// 중앙 삼각형 에너지 코어 + 여러 겹의 회전 링 + 네온 발광 + 금속 글씨 + 데이터 입자.
// 앱(움직이는 로고)과 자산 생성 스크립트(PNG/ICO/배경화면)가 같은 코드를 사용한다.

export interface LogoOptions {
  color?: string; // 기본 #38bdf8
  glow?: number; // 0~1
  /** 엠블럼 아래 J.A.R.V.I.S 글씨 */
  withText?: boolean;
  /** 아이콘용 어두운 원형 배경 */
  background?: 'none' | 'circle' | 'square';
  /** 앱 안에서 CSS 애니메이션용 class 부여 */
  animated?: boolean;
  idPrefix?: string;
}

function hexToRgb(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
export function shade(hex: string, f: number) {
  const { r, g, b } = hexToRgb(hex);
  const m = (v: number) => Math.round(f >= 0 ? v + (255 - v) * f : v * (1 + f));
  return '#' + [m(r), m(g), m(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

function arc(cx: number, cy: number, r: number, a0: number, a1: number) {
  const p = (a: number) => [cx + r * Math.cos((a * Math.PI) / 180), cy + r * Math.sin((a * Math.PI) / 180)];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(a1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** 결정적 의사난수 (자산이 매번 같게 생성되도록) */
function rng(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}

/** 512x512 엠블럼 (withText면 512x640) */
export function jarvisLogoSvg(o: LogoOptions = {}): string {
  const c = o.color ?? '#38bdf8';
  const glow = o.glow ?? 1;
  const id = o.idPrefix ?? 'j';
  const light = shade(c, 0.55);
  const pale = shade(c, 0.85);
  const dark = shade(c, -0.55);
  const H = o.withText ? 640 : 512;
  const cx = 256, cy = 256;
  const cls = (name: string) => (o.animated ? ` class="${name}"` : '');
  const rand = rng(7);

  const ticks: string[] = [];
  for (let i = 0; i < 120; i++) {
    const a = (i * 3 * Math.PI) / 180;
    const long = i % 10 === 0;
    const r0 = long ? 222 : 228, r1 = 238;
    ticks.push(`<line x1="${(cx + r0 * Math.cos(a)).toFixed(1)}" y1="${(cy + r0 * Math.sin(a)).toFixed(1)}" x2="${(cx + r1 * Math.cos(a)).toFixed(1)}" y2="${(cy + r1 * Math.sin(a)).toFixed(1)}" stroke-width="${long ? 3 : 1.4}" opacity="${long ? 0.95 : 0.55}"/>`);
  }
  const particles: string[] = [];
  for (let i = 0; i < 46; i++) {
    const a = rand() * Math.PI * 2;
    const r = 100 + rand() * 150;
    const s = 0.8 + rand() * 2.2;
    particles.push(`<circle cx="${(cx + r * Math.cos(a)).toFixed(1)}" cy="${(cy + r * Math.sin(a)).toFixed(1)}" r="${s.toFixed(1)}" opacity="${(0.35 + rand() * 0.6).toFixed(2)}"/>`);
  }
  // 정삼각형 (위쪽 꼭짓점)
  const tri = (r: number) => [0, 120, 240].map((d) => { const a = ((d - 90) * Math.PI) / 180; return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`; }).join(' ');

  const bg = o.background === 'circle'
    ? `<circle cx="256" cy="256" r="252" fill="url(#${id}bg)"/>`
    : o.background === 'square' ? `<rect width="512" height="${H}" rx="0" fill="url(#${id}bg)"/>` : '';

  const text = o.withText
    ? `<g filter="url(#${id}softglow)">
        <text x="256" y="590" text-anchor="middle" font-family="Orbitron, 'Segoe UI', 'DejaVu Sans', Arial, sans-serif" font-weight="700" font-size="54" letter-spacing="9" fill="url(#${id}metal)" stroke="${light}" stroke-width="0.8">J.A.R.V.I.S</text>
      </g>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 ${H}" width="512" height="${H}">
<defs>
  <radialGradient id="${id}bg" cx="50%" cy="50%" r="50%">
    <stop offset="0%" stop-color="${shade(c, -0.78)}"/><stop offset="70%" stop-color="#020617"/><stop offset="100%" stop-color="#01030a"/>
  </radialGradient>
  <radialGradient id="${id}core" cx="50%" cy="50%" r="50%">
    <stop offset="0%" stop-color="#ffffff"/><stop offset="35%" stop-color="${pale}"/><stop offset="70%" stop-color="${c}"/><stop offset="100%" stop-color="${c}" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="${id}halo" cx="50%" cy="50%" r="50%">
    <stop offset="0%" stop-color="${c}" stop-opacity="${(0.55 * glow).toFixed(2)}"/><stop offset="60%" stop-color="${c}" stop-opacity="${(0.12 * glow).toFixed(2)}"/><stop offset="100%" stop-color="${c}" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="${id}metal" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#ffffff"/><stop offset="45%" stop-color="${pale}"/><stop offset="55%" stop-color="${shade(c, -0.2)}"/><stop offset="100%" stop-color="${light}"/>
  </linearGradient>
  <linearGradient id="${id}ring" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="${light}"/><stop offset="50%" stop-color="${c}"/><stop offset="100%" stop-color="${dark}"/>
  </linearGradient>
  <filter id="${id}glow" x="-50%" y="-50%" width="200%" height="200%">
    <feGaussianBlur stdDeviation="${(6 * glow + 0.01).toFixed(2)}" result="b"/>
    <feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <filter id="${id}softglow" x="-30%" y="-60%" width="160%" height="220%">
    <feGaussianBlur stdDeviation="${(3.5 * glow + 0.01).toFixed(2)}" result="b"/>
    <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
</defs>
${bg}
<circle cx="256" cy="256" r="250" fill="url(#${id}halo)"${cls('j-halo')}/>
<g fill="none" stroke="url(#${id}ring)" filter="url(#${id}glow)">
  <g${cls('j-ring j-r1')} stroke="${light}">${ticks.join('')}</g>
  <g${cls('j-ring j-r2')} stroke-width="10" stroke-linecap="round">
    <path d="${arc(cx, cy, 200, -80, 20)}"/><path d="${arc(cx, cy, 200, 40, 140)}"/><path d="${arc(cx, cy, 200, 160, 260)}"/>
  </g>
  <g${cls('j-ring j-r3')} stroke-width="3" stroke="${c}">
    <circle cx="256" cy="256" r="172" stroke-dasharray="26 10 4 10" opacity="0.9"/>
  </g>
  <g${cls('j-ring j-r4')} stroke="${light}">
    <circle cx="256" cy="256" r="146" stroke-width="1.6" opacity="0.8"/>
    <path d="${arc(cx, cy, 136, 200, 340)}" stroke-width="5"/><path d="${arc(cx, cy, 136, 20, 160)}" stroke-width="5"/>
  </g>
  <g${cls('j-ring j-r5')} stroke="${pale}" stroke-width="2">
    <circle cx="256" cy="256" r="112" stroke-dasharray="3 7"/>
  </g>
</g>
<g${cls('j-particles')} fill="${pale}">${particles.join('')}</g>
<g${cls('j-core')} filter="url(#${id}glow)">
  <polygon points="${tri(96)}" fill="none" stroke="${c}" stroke-width="5" stroke-linejoin="round"/>
  <polygon points="${tri(78)}" fill="${shade(c, -0.6)}" fill-opacity="0.55" stroke="${light}" stroke-width="2.5" stroke-linejoin="round"/>
  <polygon points="${tri(52)}" fill="url(#${id}core)" stroke="${pale}" stroke-width="1.5"/>
  <circle cx="256" cy="262" r="16" fill="#ffffff" opacity="0.95"/>
</g>
${text}
</svg>`;
}

/** 배경화면 SVG (가로 4K/FHD, 세로 iPhone) */
export function jarvisWallpaperSvg(w: number, h: number, o: { color?: string; lockscreen?: boolean } = {}): string {
  const c = o.color ?? '#38bdf8';
  const portrait = h > w;
  const emblem = Math.round(Math.min(w, h) * (portrait ? 0.62 : 0.5));
  const ex = Math.round((w - emblem) / 2);
  const ey = Math.round(portrait ? (o.lockscreen ? h * 0.52 : h * 0.36) - emblem / 2 : h * 0.44 - emblem / 2);
  const inner = jarvisLogoSvg({ color: c, idPrefix: 'w' }).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  const grid = Math.round(Math.min(w, h) / 18);
  const rand = rng(42);
  const dots: string[] = [];
  for (let i = 0; i < Math.round((w * h) / 9000); i++) {
    dots.push(`<circle cx="${(rand() * w).toFixed(0)}" cy="${(rand() * h).toFixed(0)}" r="${(0.6 + rand() * 1.8).toFixed(1)}" opacity="${(0.1 + rand() * 0.5).toFixed(2)}"/>`);
  }
  const fs = Math.round(Math.min(w, h) * (portrait ? 0.075 : 0.06));
  const ty = ey + emblem + fs * 1.6;
  const sub = Math.round(fs * 0.38);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs>
  <radialGradient id="bgw" cx="50%" cy="${portrait ? (o.lockscreen ? 52 : 36) : 44}%" r="75%">
    <stop offset="0%" stop-color="${shade(c, -0.72)}"/><stop offset="45%" stop-color="#03101f"/><stop offset="100%" stop-color="#01040a"/>
  </radialGradient>
  <pattern id="grid" width="${grid}" height="${grid}" patternUnits="userSpaceOnUse">
    <path d="M ${grid} 0 L 0 0 0 ${grid}" fill="none" stroke="${c}" stroke-width="1" opacity="0.07"/>
  </pattern>
  <linearGradient id="metalw" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#ffffff"/><stop offset="50%" stop-color="${shade(c, 0.8)}"/><stop offset="56%" stop-color="${shade(c, -0.15)}"/><stop offset="100%" stop-color="${shade(c, 0.5)}"/>
  </linearGradient>
  <filter id="tglow" x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="${(fs / 14).toFixed(1)}" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
</defs>
<rect width="${w}" height="${h}" fill="url(#bgw)"/>
<rect width="${w}" height="${h}" fill="url(#grid)"/>
<g fill="${shade(c, 0.6)}">${dots.join('')}</g>
<g stroke="${c}" fill="none" opacity="0.25">
  <circle cx="${w / 2}" cy="${ey + emblem / 2}" r="${emblem * 0.72}" stroke-width="1.5" stroke-dasharray="4 14"/>
  <circle cx="${w / 2}" cy="${ey + emblem / 2}" r="${emblem * 0.86}" stroke-width="1"/>
</g>
<svg x="${ex}" y="${ey}" width="${emblem}" height="${emblem}" viewBox="0 0 512 512">${inner}</svg>
${o.lockscreen ? '' : `<g filter="url(#tglow)">
  <text x="${w / 2}" y="${ty}" text-anchor="middle" font-family="Orbitron, 'Segoe UI', 'DejaVu Sans', Arial, sans-serif" font-weight="700" font-size="${fs}" letter-spacing="${(fs * 0.18).toFixed(0)}" fill="url(#metalw)" stroke="${shade(c, 0.4)}" stroke-width="${(fs / 60).toFixed(1)}">J.A.R.V.I.S</text>
  <text x="${w / 2}" y="${ty + sub * 2.2}" text-anchor="middle" font-family="'Segoe UI', 'DejaVu Sans', Arial, sans-serif" font-size="${sub}" letter-spacing="${(sub * 0.5).toFixed(0)}" fill="${shade(c, 0.3)}" opacity="0.85">ASTRA JARVIS AI · JUST A RATHER VERY INTELLIGENT SYSTEM</text>
</g>`}
</svg>`;
}
