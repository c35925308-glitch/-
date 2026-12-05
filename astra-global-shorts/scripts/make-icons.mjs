import { chromium } from 'playwright-core';
const out = process.argv[2];
const html = (size, pad) => `<html><body style="margin:0;width:${size}px;height:${size}px;background:#0f1117;display:grid;place-items:center">
<svg width="${size - pad * 2}" height="${size - pad * 2}" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#ff5c8a"/></linearGradient></defs>
<rect x="4" y="4" width="92" height="92" rx="22" fill="url(#g)"/>
<path d="M24 26 h52 a10 10 0 0 1 10 10 v20 a10 10 0 0 1 -10 10 h-26 l-14 12 l2 -12 h-14 a10 10 0 0 1 -10 -10 v-20 a10 10 0 0 1 10 -10 z" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>
<path d="M43 36 l16 10 l-16 10 z" fill="#fff"/></svg></body></html>`;
const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
for (const [name, size, pad] of [['icon-192.png', 192, 0], ['icon-512.png', 512, 0], ['icon-maskable-512.png', 512, 60], ['apple-touch-icon.png', 180, 0]]) {
  const p = await b.newPage({ viewport: { width: size, height: size } });
  await p.setContent(html(size, pad)); await p.screenshot({ path: `${out}/${name}` }); await p.close();
}
await b.close();
