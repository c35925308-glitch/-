// 로고/아이콘/배경화면 PNG·SVG·ICO 생성 (Node 전용, Python 불필요)
// 사용법: node scripts/generate-assets.mjs [--color #38bdf8]
import { build } from 'esbuild';
import { Resvg } from '@resvg/resvg-js';
import pngToIco from 'png-to-ico';
import { mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const color = process.argv.includes('--color') ? process.argv[process.argv.indexOf('--color') + 1] : '#38bdf8';
const tmp = join('node_modules', '.cache', 'jarvis-logo.mjs');
mkdirSync(join('node_modules', '.cache'), { recursive: true });
await build({ entryPoints: ['src/shared/logo.ts'], outfile: tmp, bundle: true, format: 'esm', platform: 'node', logLevel: 'error' });
const { jarvisLogoSvg, jarvisWallpaperSvg } = await import(pathToFileURL(join(process.cwd(), tmp)).href + '?t=' + Date.now());

const out = 'assets';
const pub = join('src', 'renderer', 'public');
mkdirSync(out, { recursive: true });
mkdirSync(join(pub, 'icons'), { recursive: true });

const render = (svg, width) => new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' } }).render().asPng();
const save = (name, data) => { writeFileSync(join(out, name), data); console.log('생성:', name, `${Math.round(data.length / 1024)}KB`); };

const logo = jarvisLogoSvg({ color, withText: true });
save('JARVIS_LOGO.svg', Buffer.from(logo));
save('JARVIS_LOGO.png', render(logo, 1024));
const emblemIcon = jarvisLogoSvg({ color, background: 'circle' });
const squareIcon = jarvisLogoSvg({ color, background: 'square' });
save('JARVIS_ICON_512.png', render(squareIcon, 512));
save('JARVIS_ICON_192.png', render(squareIcon, 192));
save('JARVIS_APPLE_TOUCH_ICON.png', render(squareIcon, 180));
const icoPngs = [256, 128, 64, 48, 32, 24, 16].map((s) => render(emblemIcon, s));
save('JARVIS_ICON.ico', await pngToIco(icoPngs));
save('JARVIS_TRAY.png', render(emblemIcon, 32));
save('JARVIS_TRAY@2x.png', render(emblemIcon, 64));
save('JARVIS_WALLPAPER_4K.png', render(jarvisWallpaperSvg(3840, 2160, { color }), 3840));
save('JARVIS_WALLPAPER_FHD.png', render(jarvisWallpaperSvg(1920, 1080, { color }), 1920));
save('JARVIS_IPHONE_WALLPAPER.png', render(jarvisWallpaperSvg(1290, 2796, { color }), 1290));
save('JARVIS_IPHONE_LOCKSCREEN.png', render(jarvisWallpaperSvg(1290, 2796, { color, lockscreen: true }), 1290));

// PWA용 사본
for (const f of ['JARVIS_ICON_512.png', 'JARVIS_ICON_192.png', 'JARVIS_APPLE_TOUCH_ICON.png', 'JARVIS_LOGO.svg', 'JARVIS_ICON.ico']) copyFileSync(join(out, f), join(pub, 'icons', f));
rmSync(tmp, { force: true });
console.log('완료');
