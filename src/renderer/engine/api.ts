// 서버 API 클라이언트 (토큰 인증, 자동 재연결 WebSocket)
import type { AllSettings } from '../../shared/settings';
import type { DictEntry } from '../../shared/korean';
import { PROBE_TIMEOUT_MS, type ProbeResult } from '../../shared/connection';
import type { CheckItem, CheckResult, CheckStatus } from '../../shared/checklist';

declare global {
  interface Window {
    jarvisDesktop?: {
      token: string;
      isDesktop: true;
      send: (channel: string, payload?: any) => void;
      invoke: (channel: string, payload?: any) => Promise<any>;
      on: (channel: string, cb: (payload: any) => void) => () => void;
    };
  }
}

export function getToken(): string | null {
  if (window.jarvisDesktop?.token) return window.jarvisDesktop.token;
  const hash = new URLSearchParams(location.hash.slice(1)).get('token');
  if (hash) { try { sessionStorage.setItem('jarvis-token', hash); } catch { /* */ } return hash; }
  try { return localStorage.getItem('jarvis-token') ?? sessionStorage.getItem('jarvis-token'); } catch { return null; }
}

export class ApiError extends Error { constructor(msg: string, public status: number) { super(msg); } }

export class JarvisApi {
  base = location.origin;
  constructor(public token: string | null = getToken()) {}

  async req(path: string, init: RequestInit = {}): Promise<Response> {
    let r: Response;
    try {
      r = await fetch(this.base + path, { ...init, headers: { 'content-type': 'application/json', ...(this.token ? { 'x-jarvis-token': this.token } : {}), ...(init.headers ?? {}) } });
    } catch {
      throw new ApiError('자비스 서버(PC)에 연결할 수 없습니다. PC에서 자비스가 실행 중인지, 같은 와이파이/VPN에 연결되어 있는지 확인하세요.', 0);
    }
    if (!r.ok && r.status !== 204) {
      let msg = `오류 (${r.status})`;
      try { msg = (await r.json()).error ?? msg; } catch { /* */ }
      throw new ApiError(msg, r.status);
    }
    return r;
  }
  async json<T = any>(path: string, init: RequestInit = {}): Promise<T> { return (await this.req(path, init)).json(); }

  health() { return this.json('/api/health'); }
  /** 연결 확인: 걸린 시간과 시간 초과 여부까지 돌려줌 (끊긴 이유 추정용) */
  async probe(): Promise<ProbeResult & { body?: any }> {
    const t0 = performance.now();
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    try {
      const r = await fetch(this.base + '/api/health', { cache: 'no-store', headers: this.token ? { 'x-jarvis-token': this.token } : {}, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      const elapsedMs = performance.now() - t0;
      if (!r.ok) return { ok: false, status: r.status, elapsedMs, timedOut: false, online };
      return { ok: true, status: r.status, elapsedMs, timedOut: false, online, body: await r.json().catch(() => null) };
    } catch (e: any) {
      return { ok: false, elapsedMs: performance.now() - t0, timedOut: e?.name === 'TimeoutError' || e?.name === 'AbortError', online };
    }
  }
  settings() { return this.json<AllSettings>('/api/settings'); }
  saveSettings(patch: Partial<{ [K in keyof AllSettings]: Partial<AllSettings[K]> }>) { return this.json<AllSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }); }
  resetSettings() { return this.json<AllSettings>('/api/settings/reset', { method: 'POST' }); }
  dictionary() { return this.json<DictEntry[]>('/api/dictionary'); }
  addDictionary(heard: string, intended: string) { return this.json<DictEntry>('/api/dictionary', { method: 'POST', body: JSON.stringify({ heard, intended }) }); }
  deleteDictionary(id: number) { return this.json(`/api/dictionary/${id}`, { method: 'DELETE' }); }
  history(limit = 100) { return this.json<any[]>(`/api/history?limit=${limit}`); }
  clearHistory(opts: { backups?: boolean; confirm?: boolean } = {}) { return this.json<{ ok: boolean; backups: { files: number; removed: number } | null }>('/api/history', { method: 'DELETE', body: JSON.stringify(opts) }); }
  /** 절전에서 돌아옴: 서버가 음성 인식 엔진을 확인·다시 켬 */
  resume() { return this.json<{ ok: boolean; stt: boolean }>('/api/resume', { method: 'POST', body: '{}' }); }
  // ----- 날씨 (켜기는 PC에서, 동의 필요) -----
  weatherSettings() { return this.json<any>('/api/weather/settings'); }
  saveWeather(p: { enabled?: boolean; consent?: boolean; placeId?: string; lat?: number; lon?: number; name?: string }) { return this.json('/api/weather/settings', { method: 'PUT', body: JSON.stringify(p) }); }
  weatherNow(day = 0) { return this.json<{ enabled: boolean; ok?: boolean; text: string }>(`/api/weather?day=${day}`); }
  // ----- 시작 마법사 (PC 전용) -----
  setup() { return this.json<{ steps: Record<string, 'done' | 'skipped'>; current: any; finishedAt: number | null; laterAt: number | null; autoOpen: boolean }>('/api/setup'); }
  saveSetup(p: { steps?: Record<string, string>; current?: string; later?: boolean; finished?: boolean; restart?: boolean }) { return this.json('/api/setup', { method: 'PUT', body: JSON.stringify(p) }); }
  // ----- 실기 점검 도우미 -----
  check() { return this.json<{ items: CheckItem[]; results: Record<string, CheckResult> }>('/api/check'); }
  saveCheck(id: string, r: { status: CheckStatus; note: string; measured?: string }) { return this.json<Record<string, CheckResult>>(`/api/check/item/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(r) }); }
  resetCheck() { return this.json('/api/check', { method: 'DELETE', body: JSON.stringify({ confirm: true }) }); }
  autoCheck(kind: string) { return this.json<{ measured: string; suggest: CheckStatus }>(`/api/check/auto/${encodeURIComponent(kind)}`, { method: 'POST', body: '{}' }); }
  checkReport() { return this.json<{ file: string; content: string }>('/api/check/report', { method: 'POST', body: '{}' }); }
  // ----- 호출어 기록 -----
  wakeLog() { return this.json<Array<{ id: number; kind: 'false' | 'near' | 'barge'; heard: string; score: number; ts: number }>>('/api/wake/log'); }
  clearWakeLog(id?: number) { return this.json(id ? `/api/wake/log/${id}` : '/api/wake/log', { method: 'DELETE' }); }
  /** 말하는 중 끼어들어 멈춘 말을 호출어 기록에 남김 (잘못 멈췄으면 사용자가 보고 고침) */
  logBarge(heard: string) { return this.json('/api/wake/barge', { method: 'POST', body: JSON.stringify({ heard }) }); }
  reportFalseWake() { return this.json<{ logged: boolean; heard?: string }>('/api/wake/false', { method: 'POST', body: '{}' }); }
  // ----- 업데이트 (PC 전용) -----
  updateStatus() { return this.json<any>('/api/update/status'); }
  updateSetting(enabled: boolean) { return this.json<any>('/api/update/setting', { method: 'POST', body: JSON.stringify({ enabled }) }); }
  updateCheck() { return this.json<any>('/api/update/check', { method: 'POST', body: '{}' }); }
  updateDownload() { return this.json<any>('/api/update/download', { method: 'POST', body: '{}' }); }
  updateCancel() { return this.json<any>('/api/update/cancel', { method: 'POST', body: '{}' }); }
  // ----- 내 데이터 (PC 전용) -----
  dataSummary() { return this.json<any>('/api/data/summary'); }
  backupPreview(keep: number) { return this.json<{ files: string[] }>('/api/data/backups/preview?keep=' + keep); }
  setBackupKeep(keep: number, confirm: boolean) { return this.json<{ keep: number; deleted: string[] }>('/api/data/backups/keep', { method: 'POST', body: JSON.stringify({ keep, confirm }) }); }
  async exportData(recordings: boolean): Promise<Blob> { return (await this.req('/api/data/export' + (recordings ? '?recordings=1' : ''))).blob(); }
  importPreview(text: string) { return this.json<any>('/api/data/import/preview', { method: 'POST', body: text }); }
  importData(text: string, mode: 'merge' | 'replace', recordings: boolean) { return this.json<any>(`/api/data/import?mode=${mode}&confirm=1${recordings ? '&recordings=1' : ''}`, { method: 'POST', body: text }); }
  resetAllData(confirm: string, recordings: boolean) { return this.json<{ backup: string; recordings: number }>('/api/data/reset', { method: 'POST', body: JSON.stringify({ confirm, recordings }) }); }
  profile() { return this.json<Record<string, any>>('/api/profile'); }
  saveProfile(p: Record<string, any>) { return this.json('/api/profile', { method: 'POST', body: JSON.stringify(p) }); }
  recognitions() { return this.json<any[]>('/api/recognitions'); }
  memories() { return this.json<Array<{ id: number; text: string; importance: number; created: number; lastUsed: number }>>('/api/memories'); }
  addMemory(text: string, importance = 2) { return this.json('/api/memories', { method: 'POST', body: JSON.stringify({ text, importance }) }); }
  updateMemory(id: number, text: string) { return this.json(`/api/memories/${id}`, { method: 'PUT', body: JSON.stringify({ text }) }); }
  deleteMemory(id: number) { return this.json(`/api/memories/${id}`, { method: 'DELETE' }); }
  clearMemories() { return this.json('/api/memories', { method: 'DELETE' }); }
  historySummary() { return this.json<{ summary: string; count: number }>('/api/history/summary'); }
  summarizeHistory(deleteOriginal: boolean) { return this.json<{ summary: string; summarized: number; deleted: number }>('/api/history/summarize', { method: 'POST', body: JSON.stringify({ deleteOriginal }) }); }
  reminders() { return this.json<any[]>('/api/reminders'); }
  addReminder(r: { kind: 'timer' | 'alarm'; label: string; ms?: number; due?: number; repeat?: string }) { return this.json('/api/reminders', { method: 'POST', body: JSON.stringify(r) }); }
  deleteReminder(id: number) { return this.json(`/api/reminders/${id}`, { method: 'DELETE' }); }
  clearReminders() { return this.json('/api/reminders', { method: 'DELETE' }); }
  /** 반복 규칙·시각("07:30")·이름 고치기 */
  updateReminder(id: number, p: { repeat?: string; time?: string; label?: string }) { return this.json(`/api/reminders/${id}`, { method: 'PUT', body: JSON.stringify(p) }); }
  /** 울린 알람을 n분 뒤에 다시 */
  snoozeReminder(id: number, minutes = 5) { return this.json(`/api/reminders/${id}/snooze`, { method: 'POST', body: JSON.stringify({ minutes }) }); }
  memos() { return this.json<any[]>('/api/memos'); }
  addMemo(text: string) { return this.json('/api/memos', { method: 'POST', body: JSON.stringify({ text }) }); }
  deleteMemo(id: number) { return this.json(`/api/memos/${id}`, { method: 'DELETE' }); }
  clearMemos() { return this.json('/api/memos', { method: 'DELETE' }); }
  openApp(app: string) { return this.json('/api/apps/open', { method: 'POST', body: JSON.stringify({ app }) }); }
  suggestions() { return this.json<Array<{ heard: string; intended: string; count: number; example: string }>>('/api/suggestions'); }
  sttModels() { return this.json<any>('/api/stt/models'); }
  setSttModel(model: string) { return this.json('/api/stt/model', { method: 'POST', body: JSON.stringify({ model }) }); }
  downloadSttModel(model: string) { return this.json('/api/stt/download', { method: 'POST', body: JSON.stringify({ model }) }); }
  command(cmd: string, args: any = {}) { return this.json('/api/command', { method: 'POST', body: JSON.stringify({ cmd, args }) }); }
  emergencyStop() { return this.json('/api/emergency-stop', { method: 'POST' }); }
  sync() { return this.json('/api/sync', { method: 'POST' }); }
  pairStart() { return this.json('/api/pair/start', { method: 'POST' }); }
  devices() { return this.json<any[]>('/api/devices'); }
  removeDevice(id: string) { return this.json(`/api/devices/${id}`, { method: 'DELETE' }); }
  voices() { return this.json<any[]>('/api/voices'); }

  async stt(wav: Uint8Array, mode: 'wake' | 'utterance' | 'test' | 'wake-test'): Promise<{ raw: string; text: string; corrections: any[]; complete: boolean; wake: { found: boolean; rest: string; score: number }; level: number; seconds: number }> {
    const r = await this.req(`/api/stt?mode=${mode}`, { method: 'POST', body: wav as unknown as BodyInit, headers: { 'content-type': 'audio/wav' } });
    return r.json();
  }

  /** 음성 합성: WAV 바이트, 엔진이 없으면 null */
  async tts(text: string, preview?: any): Promise<ArrayBuffer | null> {
    const r = await this.req('/api/tts', { method: 'POST', body: JSON.stringify({ text, preview }) });
    if (r.status === 204) return null;
    return r.arrayBuffer();
  }

  /** AI 대화 스트리밍: 문장마다 콜백 */
  async chat(text: string, onSentence: (s: string) => void, signal?: AbortSignal, mode?: 'easier'): Promise<string> {
    const r = await this.req('/api/chat', { method: 'POST', body: JSON.stringify({ text, mode }), signal });
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let reply = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const m = JSON.parse(line);
        if (m.type === 'sentence') onSentence(m.text);
        else if (m.type === 'done') reply = m.reply;
        else if (m.type === 'error') throw new ApiError(m.message, 500);
      }
    }
    return reply;
  }

  /** 실시간 동기화 WebSocket (끊기면 자동 재연결) */
  connect(onMessage: (m: any) => void, onStatus: (connected: boolean) => void): { send: (m: any) => void; close: () => void; reconnect: () => void } {
    let ws: WebSocket | null = null;
    let closed = false;
    let delay = 1000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      clearTimeout(timer);
      if (closed) return;
      const url = this.base.replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(this.token ?? '');
      ws = new WebSocket(url);
      ws.onopen = () => { delay = 1000; onStatus(true); };
      ws.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch { /* */ } };
      ws.onclose = (e) => {
        onStatus(false);
        if (e.code === 4001) { onMessage({ type: 'revoked' }); return; }
        if (!closed) timer = setTimeout(open, delay);
        delay = Math.min(delay * 1.7, 15000);
      };
      ws.onerror = () => ws?.close();
    };
    open();
    return {
      send: (m) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); },
      close: () => { closed = true; clearTimeout(timer); ws?.close(); },
      // 잠금·절전에서 돌아왔을 때: 끊겨 있으면 기다리지 않고 바로 다시 연결
      reconnect: () => { if (!closed && ws?.readyState !== WebSocket.OPEN && ws?.readyState !== WebSocket.CONNECTING) { delay = 1000; open(); } },
    };
  }
}
