// 화면(렌더러)에 안전한 기능만 노출
import { contextBridge, ipcRenderer } from 'electron';

const ALLOWED = /^(tools|dialog|project|job|voice|file|shell|capcut|discover|settings|youtube):[A-Za-z]+$/;

contextBridge.exposeInMainWorld('studio', {
  call: (ch: string, ...args: unknown[]) => {
    if (!ALLOWED.test(ch)) return Promise.resolve({ ok: false, error: '허용되지 않은 요청: ' + ch });
    return ipcRenderer.invoke(ch, ...args);
  },
  on: (cb: (ev: string, data: unknown) => void) => {
    const fn = (_e: unknown, ev: string, data: unknown) => cb(ev, data);
    ipcRenderer.on('studio:event', fn);
    return () => ipcRenderer.removeListener('studio:event', fn);
  },
  mediaUrl: (p: string) => 'studio-media://local/' + encodeURIComponent(p.replace(/\\/g, '/').replace(/^\/+/, '')).replace(/%2F/g, '/') + '?v=' + Date.now(),
  platform: process.platform,
});
