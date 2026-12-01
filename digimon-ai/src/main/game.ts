// 게임 실행 감지, 게임 창 찾기, 화면 캡처, 공식 런처 실행, 예약 종료
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { desktopCapturer, screen, shell, type NativeImage } from 'electron';
import type { RgbaImage } from '../core/gauge';

export function listProcesses(): Promise<string[]> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (err) return resolve([]);
        resolve(out.split(/\r?\n/).map((l) => l.split('","')[0]?.replace(/^"/, '') ?? '').filter(Boolean));
      });
    } else {
      execFile('ps', ['-eo', 'comm='], { maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? [] : out.split('\n').map((s) => s.trim()).filter(Boolean)));
    }
  });
}

export async function isGameRunning(names: string[]): Promise<{ running: boolean; name?: string }> {
  const procs = await listProcesses();
  const lower = new Set(procs.map((p) => p.toLowerCase()));
  const hit = names.find((n) => lower.has(n.toLowerCase()));
  return { running: !!hit, name: hit };
}

export interface CaptureResult { frame: RgbaImage; image: NativeImage; title: string; isWindow: boolean }

/**
 * 게임 창 캡처 (Windows 화면 캡처 API를 사용하는 Electron desktopCapturer - 게임 메모리에 접근하지 않음)
 * keywords가 비어 있거나 testScreen=true면 주 모니터 전체를 캡처
 */
export async function captureGame(keywords: string[], maxWidth: number, testScreen = false): Promise<CaptureResult | null> {
  const disp = screen.getPrimaryDisplay();
  const sf = disp.scaleFactor || 1;
  const full = { width: Math.round(disp.size.width * sf), height: Math.round(disp.size.height * sf) };
  const scale = Math.min(1, maxWidth / full.width);
  const thumbnailSize = { width: Math.round(full.width * scale), height: Math.round(full.height * scale) };
  const types: ('window' | 'screen')[] = testScreen ? ['screen'] : ['window'];
  const sources = await desktopCapturer.getSources({ types, thumbnailSize, fetchWindowIcons: false });
  const kw = keywords.map((k) => k.toLowerCase());
  const src = testScreen ? sources[0] : sources.find((s) => kw.some((k) => s.name.toLowerCase().includes(k)) && !/ASTRA DIGIMON AI/i.test(s.name));
  if (!src || src.thumbnail.isEmpty()) return null;
  const img = src.thumbnail;
  const size = img.getSize();
  // toBitmap(): Windows/Linux 모두 BGRA 순서
  const data = new Uint8Array(img.toBitmap());
  return { frame: { width: size.width, height: size.height, data, channels: 4, bgr: true }, image: img, title: src.name, isWindow: !testScreen };
}

export async function listWindowTitles(): Promise<string[]> {
  const s = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
  return s.map((x) => x.name);
}

/** 공식 런처 실행 (사용자가 설정한 경로의 실행 파일을 그대로 연다 - 로그인 정보는 저장하지 않음) */
export async function openLauncher(path: string): Promise<string> {
  if (!path) throw new Error('설정에서 공식 게임 런처 경로를 지정하세요');
  if (!existsSync(path)) throw new Error(`런처 파일이 없습니다: ${path}`);
  if (!/\.(exe|lnk|url)$/i.test(path)) throw new Error('런처는 .exe/.lnk/.url 파일이어야 합니다');
  const err = await shell.openPath(path);
  if (err) throw new Error(err);
  return '공식 런처를 실행했습니다';
}

/** 예약 종료 시 게임 종료 (사용자가 설정에서 켠 경우에만, 일반 Windows 종료 요청) */
export function closeGame(names: string[]): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !names.length) return resolve();
    const args = names.flatMap((n) => ['/IM', n]);
    execFile('taskkill', args, { windowsHide: true }, () => resolve());
  });
}
