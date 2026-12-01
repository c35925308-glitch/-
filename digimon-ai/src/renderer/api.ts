// 메인 프로세스 호출 래퍼
import type { AppConfig, EngineStatus } from '../shared/types';

interface Bridge { invoke: (ch: string, ...a: unknown[]) => Promise<unknown>; on: (ev: string, fn: (p: unknown) => void) => () => void }
declare global { interface Window { api: Bridge } }

export const api = {
  call: <T = unknown>(ch: string, ...a: unknown[]) => window.api.invoke(ch, ...a) as Promise<T>,
  on: <T = unknown>(ev: string, fn: (p: T) => void) => window.api.on(ev, fn as (p: unknown) => void),
  status: () => window.api.invoke('status') as Promise<EngineStatus>,
  config: () => window.api.invoke('config:get') as Promise<AppConfig>,
  setConfig: (patch: unknown) => window.api.invoke('config:set', patch) as Promise<AppConfig>,
};
