// 장면 전환 감지 (FFmpeg scdet)
import { ffmpegPath } from './config.ts';
import { mustRun } from './exec.ts';
import type { Scene } from './types.ts';

export async function detectCuts(input: string, threshold = 12, onProgress?: (t: number) => void): Promise<number[]> {
  const cuts: number[] = [];
  await mustRun('장면 전환 분석', ffmpegPath(), ['-hide_banner', '-nostats', '-i', input, '-an', '-vf', `scale=192:-2,scdet=threshold=${threshold}`, '-f', 'null', '-'], {
    onStderrLine: (l) => {
      const m = /lavfi\.scd\.time:\s*([\d.]+)/.exec(l);
      if (m) { cuts.push(Number(m[1])); onProgress?.(Number(m[1])); }
    },
  });
  return dedupeCuts(cuts);
}

export function dedupeCuts(cuts: number[], minGap = 0.4): number[] {
  const out: number[] = [];
  for (const c of [...cuts].sort((a, b) => a - b)) if (!out.length || c - out[out.length - 1] >= minGap) out.push(c);
  return out;
}

export function cutsToScenes(cuts: number[], duration: number): Scene[] {
  const pts = [0, ...cuts.filter((c) => c > 0.05 && c < duration - 0.05), duration];
  const scenes: Scene[] = [];
  for (let i = 0; i < pts.length - 1; i++) scenes.push({ start: pts[i], end: pts[i + 1] });
  return scenes;
}

export function sceneAt(scenes: Scene[], t: number): number {
  for (let i = 0; i < scenes.length; i++) if (t >= scenes[i].start && t < scenes[i].end) return i;
  return scenes.length - 1;
}
