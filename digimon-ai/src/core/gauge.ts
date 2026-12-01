// 게이지(HP/DS/EXP 막대) 채움 비율 측정 - 픽셀 색상 분석 (OCR이 실패해도 동작)
import type { GaugeColor } from '../shared/types';

export interface RgbaImage { width: number; height: number; data: Uint8Array | Uint8ClampedArray; channels?: 3 | 4; bgr?: boolean }

function colorDist(r: number, g: number, b: number, c: GaugeColor): number {
  return Math.abs(r - c.r) + Math.abs(g - c.g) + Math.abs(b - c.b);
}

/**
 * 막대의 각 세로줄에서 목표 색과 비슷한 픽셀 비율을 구해 왼쪽부터 채워진 길이를 찾는다.
 * 반환: ratio(0~1), confidence(0~1: 색이 뚜렷하게 구분될수록 높음)
 */
export function measureGauge(img: RgbaImage, color: GaugeColor): { ratio: number; confidence: number } {
  const { width, height, data } = img;
  const ch = img.channels ?? 4;
  if (width < 4 || height < 1) return { ratio: 0, confidence: 0 };
  const colFill: number[] = new Array(width).fill(0);
  for (let x = 0; x < width; x++) {
    let hit = 0;
    for (let y = 0; y < height; y++) {
      const i = (y * width + x) * ch;
      const r = img.bgr ? data[i + 2] : data[i];
      const g = data[i + 1];
      const b = img.bgr ? data[i] : data[i + 2];
      if (colorDist(r, g, b, color) <= color.tolerance) hit++;
    }
    colFill[x] = hit / height;
  }
  const filled = colFill.map((v) => v >= 0.4);
  // 오른쪽 끝에서부터 처음으로 채워진 열을 찾되, 잡음(작은 섬)을 무시하기 위해 연속 구간 기준
  let lastFilled = -1;
  let run = 0;
  for (let x = 0; x < width; x++) {
    if (filled[x]) { run++; if (run >= 2 || x === 0) lastFilled = x; } else run = 0;
  }
  const ratio = lastFilled < 0 ? 0 : (lastFilled + 1) / width;
  // 신뢰도: 채워진 영역 안의 일관성 + 빈 영역 안의 일관성
  let inside = 0, outside = 0;
  for (let x = 0; x < width; x++) {
    if (x <= lastFilled) inside += filled[x] ? 1 : 0; else outside += filled[x] ? 0 : 1;
  }
  const insideN = lastFilled + 1;
  const outsideN = width - insideN;
  const consistency = ((insideN ? inside / insideN : 1) + (outsideN ? outside / outsideN : 1)) / 2;
  const anyColor = colFill.some((v) => v > 0.2) || ratio === 0;
  return { ratio: Math.round(ratio * 1000) / 1000, confidence: anyColor ? consistency : 0.2 };
}

/** 미니맵에서 적(빨간 점) 개수 대략 세기 - 연결 요소 수 */
export function countDots(img: RgbaImage, color: GaugeColor, minSize = 2): number {
  const { width, height, data } = img;
  const ch = img.channels ?? 4;
  const seen = new Uint8Array(width * height);
  const match = (x: number, y: number) => {
    const i = (y * width + x) * ch;
    const r = img.bgr ? data[i + 2] : data[i];
    const b = img.bgr ? data[i] : data[i + 2];
    return colorDist(r, data[i + 1], b, color) <= color.tolerance;
  };
  let count = 0;
  const stack: number[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    if (seen[p] || !match(x, y)) continue;
    let size = 0;
    stack.push(p); seen[p] = 1;
    while (stack.length) {
      const q = stack.pop()!; size++;
      const qx = q % width, qy = (q - qx) / width;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = qx + dx, ny = qy + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const np = ny * width + nx;
        if (!seen[np] && match(nx, ny)) { seen[np] = 1; stack.push(np); }
      }
    }
    if (size >= minSize) count++;
  }
  return count;
}

/** 화면 전체 밝기 (사망 화면의 회색/어두운 처리, 로딩 검은 화면 감지용) */
export function meanBrightness(img: RgbaImage): number {
  const ch = img.channels ?? 4;
  let s = 0; const n = img.width * img.height;
  const step = Math.max(1, Math.floor(n / 20000));
  let c = 0;
  for (let p = 0; p < n; p += step) { const i = p * ch; s += (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 3; c++; }
  return c ? s / c : 0;
}

/** 채도 평균 (사망 시 흑백 화면 감지) */
export function meanSaturation(img: RgbaImage): number {
  const ch = img.channels ?? 4;
  const n = img.width * img.height;
  const step = Math.max(1, Math.floor(n / 20000));
  let s = 0, c = 0;
  for (let p = 0; p < n; p += step) {
    const i = p * ch;
    const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    s += mx === 0 ? 0 : (mx - mn) / mx; c++;
  }
  return c ? s / c : 0;
}

/** 스킬 아이콘 칸별 밝기로 재사용 대기 여부 추정 (대기 중 아이콘은 어둡게 표시됨) */
export function skillSlotsReady(img: RgbaImage, slots: number, darkThreshold = 70): boolean[] {
  const ch = img.channels ?? 4;
  const out: boolean[] = [];
  const w = Math.floor(img.width / slots);
  for (let s = 0; s < slots; s++) {
    let sum = 0, n = 0;
    for (let y = 0; y < img.height; y += 2) for (let x = s * w; x < (s + 1) * w; x += 2) {
      const i = (y * img.width + x) * ch;
      sum += (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 3; n++;
    }
    out.push(n ? sum / n > darkThreshold : false);
  }
  return out;
}
