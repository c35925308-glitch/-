// 화면에 노출하는 안전한 API (허용된 요청만, Node API 노출 없음)
import { contextBridge, ipcRenderer, webUtils } from 'electron';

const INVOKE = new Set([
  'tools:status', 'tools:open-dir', 'videos:list', 'videos:pick-files', 'videos:pick-folder', 'videos:import', 'videos:check', 'videos:set-rights',
  'videos:remove', 'videos:preview', 'videos:preview-proxy', 'videos:thumb', 'videos:reveal', 'jobs:list', 'jobs:start', 'jobs:cancel', 'jobs:logs',
  'jobs:open', 'jobs:result', 'edit:load', 'edit:source-proxy', 'edit:tts-preview', 'edit:rerender', 'install:items', 'install:run', 'install:cancel', 'install:ollama-site', 'jobs:details', 'jobs:set-thumbnail', 'jobs:capcut', 'clip:write', 'cache:clean', 'settings:get', 'settings:save', 'settings:pick', 'app:info',
]);
const ON = new Set(['video:updated', 'video:thumb', 'job:update', 'install:progress']);

contextBridge.exposeInMainWorld('studio', {
  invoke: (ch: string, ...args: unknown[]) => (INVOKE.has(ch) ? ipcRenderer.invoke(ch, ...args) : Promise.reject(new Error('허용되지 않은 요청: ' + ch))),
  on: (ch: string, cb: (p: unknown) => void) => {
    if (!ON.has(ch)) return () => {};
    const h = (_e: unknown, p: unknown) => cb(p);
    ipcRenderer.on(ch, h);
    return () => ipcRenderer.removeListener(ch, h);
  },
  /** 드래그 앤 드롭한 파일·폴더의 실제 경로 */
  pathOf: (f: File) => webUtils.getPathForFile(f),
});
