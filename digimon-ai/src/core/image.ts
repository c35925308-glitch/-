// 이미지 자르기·전처리·PNG 인코딩 (OpenCV를 쓸 수 없을 때도 동작하는 순수 JS 경로)
import { deflateSync } from 'node:zlib';
import type { Rect } from '../shared/types';
import type { RgbaImage } from './gauge';

/** 비율 좌표(0~1)를 실제 픽셀 사각형으로 - 화면 해상도가 바뀌어도 같은 위치를 가리킴 */
export function roiToPixels(r: Rect, width: number, height: number) {
  const x = Math.max(0, Math.min(width - 1, Math.round(r.x * width)));
  const y = Math.max(0, Math.min(height - 1, Math.round(r.y * height)));
  const w = Math.max(1, Math.min(width - x, Math.round(r.w * width)));
  const h = Math.max(1, Math.min(height - y, Math.round(r.h * height)));
  return { x, y, w, h };
}

/** 4채널 이미지 자르기 (BGRA/RGBA 그대로 유지) */
export function crop(img: RgbaImage, r: { x: number; y: number; w: number; h: number }): RgbaImage {
  const ch = img.channels ?? 4;
  const out = new Uint8Array(r.w * r.h * ch);
  for (let y = 0; y < r.h; y++) {
    const src = ((r.y + y) * img.width + r.x) * ch;
    out.set(img.data.subarray(src, src + r.w * ch), y * r.w * ch);
  }
  return { width: r.w, height: r.h, data: out, channels: ch as 3 | 4, bgr: img.bgr };
}

/** 회색조 + 정수배 확대 + 대비 정규화 + (필요시) 반전 → 글자는 검정, 배경은 흰색 */
export function preprocessForOcr(img: RgbaImage, scale = 3, binarize = true): { width: number; height: number; gray: Uint8Array } {
  const ch = img.channels ?? 4;
  const W = img.width, H = img.height;
  const g = new Uint8Array(W * H);
  let min = 255, max = 0;
  for (let p = 0; p < W * H; p++) {
    const i = p * ch;
    const r = img.bgr ? img.data[i + 2] : img.data[i];
    const b = img.bgr ? img.data[i] : img.data[i + 2];
    const v = Math.round(0.299 * r + 0.587 * img.data[i + 1] + 0.114 * b);
    g[p] = v; if (v < min) min = v; if (v > max) max = v;
  }
  const range = Math.max(1, max - min);
  let sum = 0;
  for (let p = 0; p < g.length; p++) { g[p] = Math.round(((g[p] - min) * 255) / range); sum += g[p]; }
  const mean = sum / g.length;
  const invert = mean < 128; // 게임 UI는 대부분 어두운 배경 + 밝은 글자
  const thr = binarize ? otsu(g) : -1;
  const OW = W * scale, OH = H * scale;
  const out = new Uint8Array(OW * OH);
  for (let y = 0; y < OH; y++) for (let x = 0; x < OW; x++) {
    let v = g[Math.floor(y / scale) * W + Math.floor(x / scale)];
    if (thr >= 0) v = v > thr ? 255 : 0;
    out[y * OW + x] = invert ? 255 - v : v;
  }
  return { width: OW, height: OH, gray: out };
}

export function otsu(g: Uint8Array): number {
  const hist = new Array(256).fill(0);
  for (const v of g) hist[v]++;
  const total = g.length;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

// ---------- 최소 PNG 인코더 (회색조 8비트, RGBA 8비트) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function encodePng(width: number, height: number, pixels: Uint8Array, channels: 1 | 4): Buffer {
  const colorType = channels === 1 ? 0 : 6;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (stride + 1)] = 0; raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1); }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array(0))]);
}

/** BGRA → RGBA 복사 */
export function toRgba(img: RgbaImage): Uint8Array {
  const ch = img.channels ?? 4;
  const out = new Uint8Array(img.width * img.height * 4);
  for (let p = 0; p < img.width * img.height; p++) {
    const i = p * ch, o = p * 4;
    out[o] = img.bgr ? img.data[i + 2] : img.data[i]; out[o + 1] = img.data[i + 1]; out[o + 2] = img.bgr ? img.data[i] : img.data[i + 2]; out[o + 3] = 255;
  }
  return out;
}

/** 두 프레임의 차이 (변화가 거의 없으면 OCR 생략해 CPU 절약) */
export function frameDiff(a: RgbaImage, b: RgbaImage): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  const ch = a.channels ?? 4;
  const n = a.width * a.height;
  const step = Math.max(1, Math.floor(n / 5000));
  let d = 0, c = 0;
  for (let p = 0; p < n; p += step) { const i = p * ch; d += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]); c++; }
  return d / (c * 765);
}
