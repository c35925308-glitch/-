// 안전한 IPC 브리지 (contextIsolation 활성화, nodeIntegration 비활성화)
// 허용된 채널만 노출하고, Node API는 노출하지 않는다.
import { contextBridge, ipcRenderer } from 'electron';

const SEND = new Set(['engine:state', 'engine:error', 'engine:mic', 'engine:server', 'overlay:request-mode', 'overlay:move', 'overlay:move-end', 'ui:command', 'panel:open', 'tray:menu', 'emergency-stop']);
const INVOKE = new Set(['desktop:displays', 'desktop:autolaunch-get', 'desktop:autolaunch-set', 'desktop:shortcut', 'wallpaper:apply', 'wallpaper:restore', 'overlay:set-mode', 'engine:get-state', 'update:install', 'update:rollback']);
const ON = new Set(['overlay:mode', 'engine:command', 'engine:state', 'engine:mic', 'panel:dialog']);

const token: string = ipcRenderer.sendSync('desktop:token');

contextBridge.exposeInMainWorld('jarvisDesktop', {
  token,
  isDesktop: true,
  send: (channel: string, payload?: unknown) => { if (SEND.has(channel)) ipcRenderer.send(channel, payload); },
  invoke: (channel: string, payload?: unknown) => (INVOKE.has(channel) ? ipcRenderer.invoke(channel, payload) : Promise.reject(new Error('허용되지 않은 요청'))),
  on: (channel: string, cb: (payload: unknown) => void) => {
    if (!ON.has(channel)) return () => {};
    const h = (_e: unknown, p: unknown) => cb(p);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
});
