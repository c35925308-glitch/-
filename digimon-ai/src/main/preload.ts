// 화면(렌더러)에 허용된 기능만 노출
import { contextBridge, ipcRenderer } from 'electron';

const CHANNELS = [
  'status', 'config:get', 'config:set', 'engine:start', 'engine:pause', 'engine:resume', 'engine:emergency', 'engine:reset', 'engine:testScreen',
  'analyze:once', 'calibration:frame', 'cmd:text', 'voice:status', 'voice:transcribe', 'data:all', 'data:digimon:save', 'data:delete', 'data:quest:status',
  'data:dungeon:log', 'data:import', 'data:template', 'stats', 'report:export', 'launcher:open', 'launcher:pick', 'windows:list', 'game:check',
] as const;
const EVENTS = ['status', 'preview', 'speak', 'notice'] as const;

contextBridge.exposeInMainWorld('api', {
  invoke: async (ch: string, ...args: unknown[]) => {
    if (!(CHANNELS as readonly string[]).includes(ch)) throw new Error('허용되지 않은 요청: ' + ch);
    const r = (await ipcRenderer.invoke(ch, ...args)) as { ok: boolean; data?: unknown; error?: string };
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  on: (ev: string, fn: (p: unknown) => void) => {
    if (!(EVENTS as readonly string[]).includes(ev)) throw new Error('허용되지 않은 이벤트: ' + ev);
    const l = (_e: unknown, p: unknown) => fn(p);
    ipcRenderer.on(ev, l);
    return () => ipcRenderer.removeListener(ev, l);
  },
});
