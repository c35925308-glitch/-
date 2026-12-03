// 자비스 대화 엔진: 호출어 대기 → 등장 → 듣기(10초 대기) → 발음 보정 → AI 답변 → 음성 → 연속 대화 → 대기
import { JarvisApi, ApiError } from './api';
import { AudioHub } from './audio';
import { Endpointer, trimTrailingSilence, type VadEvent } from '../../shared/vad';
import { encodeWav } from '../../shared/wav';
import { detectRepeatMisrecognition, isSelfEcho, parseYesNo, splitSentences } from '../../shared/korean';
import { parseCommand, type ParsedCommand } from '../../shared/commands';
import { GUIDE_TEXT, parseSettingCommand } from '../../shared/a11y';
import { detectPersonalFact, findMemory, parseMemoryIntent, type MemoryIntent } from '../../shared/memory';
import { bargeActive, decideBarge, isHeadphoneLabel } from '../../shared/barge';
import { answerSchedule, describeRepeat, parseAlarmResponse } from '../../shared/reminders';
import { ALLOWED_APPS, josa, answerTimeIntent, answerCalc, formatDurationKo, formatTimeKo, parseAssistantIntent, type AssistantIntent } from '../../shared/assistant';
import { DEFAULT_SETTINGS, sensitivityRatio, type AllSettings } from '../../shared/settings';

export type JarvisState = 'off' | 'standby' | 'waking' | 'listening' | 'thinking' | 'speaking' | 'stopped';

export const STATE_LABEL: Record<JarvisState, string> = {
  off: '마이크 꺼짐',
  standby: '대기 중 · "자비스"라고 불러주세요',
  waking: '자비스 등장',
  listening: '듣고 있습니다',
  thinking: '생각 중',
  speaking: '말하는 중',
  stopped: '긴급 정지됨',
};

type Listener = (payload: any) => void;

/** 호출어 확인에 보내는 앞부분 길이 (초) */
const WAKE_PREFIX_SEC = 2.5;

/** 자비스가 말하는 중이거나 말이 끝난 뒤 이 시간 안에 "시작된" 비슷한 말만 자비스 자신의 메아리로 본다 */
const ECHO_WINDOW_MS = 1200;

/** 답이 늦을 때 먼저 하는 짧은 말 */
export const WAIT_PHRASE = '네, 잠시만요.';

export class JarvisEngine {
  api: JarvisApi;
  audio = new AudioHub();
  state: JarvisState = 'off';
  settings: AllSettings = DEFAULT_SETTINGS;
  private ep = new Endpointer();
  private listeners = new Map<string, Set<Listener>>();
  /** 자비스가 최근에 한 말 (end: 말이 끝난 시각, 말하는 중이면 Infinity) */
  private recentSpeech: Array<{ text: string; start: number; end: number }> = [];
  /** 마지막으로 사용자 말소리가 시작된 시각 (VAD) */
  private lastSpeechStartAt: number | null = null;
  /** 메아리는 말하는 중이나 끝난 직후에만 생긴다: 그 이후에 사용자가 같은 말을 따라 하는 것은 정상 명령 */
  private echoCandidates(at: number): string[] {
    return this.recentSpeech.filter((s) => s.start <= at && (s.end === Infinity || at < s.end + ECHO_WINDOW_MS)).map((s) => s.text);
  }
  private lastReply = '';
  private lastUserText = '';
  /** 직전에 알아들은 말 (같은 말을 다시 하면 처음에 잘못 들었다고 판단) */
  private lastHeard: { text: string; ts: number } | null = null;
  /** "메모장을 열까요?"처럼 실행 전에 확인이 필요한 일 */
  private pendingAction: { run: () => Promise<void>; ts: number } | null = null;
  /** 방금 울린 알람: 1분 안에 "5분 뒤에 다시" / "그만"이라고 하면 처리 */
  private ringing: { id: number; label: string; repeat: string; ts: number } | null = null;
  private ringTimer: number | null = null;
  /** "혹시 ○○라고 하셨나요?" 확인 대기 */
  private pendingConfirm: { text: string; pairs: Array<{ heard: string; intended: string }>; ts: number } | null = null;
  private chatAbort: AbortController | null = null;
  private idleTimer: number | null = null;
  private checkpointSeq = 0;
  private sttBusy = false;
  /** 호출어 확인 요청 수 (진단·측정용) */
  wakeChecks = 0;
  /** 호출어를 확인하는 동안 이어서 한 말 (버리지 않고 등장 직후 처리) */
  private queuedAudio: Float32Array | null = null;
  private speakQueue: Promise<void> = Promise.resolve();
  private generation = 0; // 긴급 정지/중단 시 진행 중 작업 무효화
  /** 녹음 테스트/목소리 등록 중에는 대화 처리 중지 */
  private recorder: ((e: VadEvent) => void) | null = null;
  /** 이 기기에서 호출어 대기를 할지 (모바일은 화면이 켜져 있을 때만) */
  wakeWordEnabled = true;
  /** false면 녹음 테스트/미리 듣기 전용 (제어판 보조 엔진): 대화를 시작하지 않는다 */
  conversationEnabled = true;
  /** 말 끊기 시 이미 대기 중인 다음 문장까지 모두 취소하기 위한 번호 */
  private speechEpoch = 0;

  constructor(api: JarvisApi) {
    this.api = api;
    this.audio.onFrame = (f) => this.onFrame(f);
    // 이어폰을 꽂거나 빼면 끼어들기 여부가 바뀜
    try { navigator.mediaDevices?.addEventListener?.('devicechange', () => { this.detectOutput(); }); } catch { /* */ }
  }

  // ---------------- 말하는 중 끼어들기 ----------------
  /** 지금 소리가 나가는 장치 이름과 이어폰·헤드셋 여부 (이름을 모르면 스피커로 봄) */
  outputLabel = '';
  headphones = false;
  private bargeBusy = false;
  async detectOutput() {
    try {
      const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
      const def = outs.find((d) => d.deviceId === 'default') ?? outs[0];
      this.outputLabel = def?.label ?? '';
      this.headphones = isHeadphoneLabel(this.outputLabel);
      this.emit('output', { label: this.outputLabel, headphones: this.headphones });
    } catch { /* 장치 목록을 못 읽으면 스피커로 봄 */ }
  }
  bargeEnabled() { return bargeActive(this.settings.voice.bargeIn ?? 'earphones', this.headphones); }
  /** 말하는 중 들린 말: 알아들은 뒤 메아리면 무시, 호출어가 있으면 끊고 새 질문 */
  private async checkBarge(audio: Float32Array, at: number) {
    if (this.bargeBusy || audio.length < 16000 * 0.4) return;
    this.bargeBusy = true;
    try {
      const r = await this.api.stt(this.toWav(audio), 'wake-test');
      const d = decideBarge(r, this.echoCandidates(at));
      if (d.action === 'echo') { this.emit('ignored', { text: r.text, reason: '자비스 자신의 음성' }); return; }
      if (d.action === 'ignore') return;
      // 알아듣는 사이에 이미 다 말했으면 끊을 것이 없음 (말하는 동안 들린 소리라 메아리일 수 있어 명령으로도 쓰지 않음)
      if (this.state !== 'speaking') return;
      this.generation++;
      this.cancelThinking();
      this.interruptSpeech();
      this.setState('listening');
      this.emit('barge', { heard: r.text, rest: d.rest });
      this.api.logBarge(r.raw || r.text).catch(() => {});
      if (d.rest) await this.handleUtterance(d.rest);
      else this.startIdle();
    } catch { /* 인식 실패: 그대로 계속 말함 */ } finally { this.bargeBusy = false; }
  }

  on(evt: string, cb: Listener) { if (!this.listeners.has(evt)) this.listeners.set(evt, new Set()); this.listeners.get(evt)!.add(cb); return () => this.listeners.get(evt)!.delete(cb); }
  private emit(evt: string, payload?: any) { this.listeners.get(evt)?.forEach((cb) => { try { cb(payload); } catch (e) { console.error(e); } }); }

  private setState(s: JarvisState, text?: string) {
    if (this.state === s && !text) return;
    this.state = s;
    this.emit('state', { state: s, label: this.stateLabel(s), text });
    this.applyVad();
  }

  /** 지금 호출어 (첫 번째) */
  get wakeWord(): string { return this.settings?.voice?.wakeWords?.[0] || '자비스'; }
  /** 상태 글: 대기 중에는 지금 호출어를 알려 줌 */
  stateLabel(s: JarvisState): string { return s === 'standby' ? `대기 중 · "${this.wakeWord}"${josa(this.wakeWord, '이라고', '라고').slice(this.wakeWord.length)} 불러주세요` : STATE_LABEL[s]; }

  /** PC 화면(제어판·위젯)이면 true: 설정에서 고른 PC 마이크를 씀 (iPhone은 자기 기본 마이크) */
  pcMic = false;

  applySettings(s: AllSettings) {
    const prevMic = this.settings?.desktop?.micDeviceId;
    this.settings = s;
    // 마이크를 바꾸면 켜져 있던 마이크를 새 장치로 다시 엶
    if (this.pcMic && this.audio.micOn && prevMic !== undefined && prevMic !== s.desktop?.micDeviceId) {
      this.audio.stopMic();
      this.micOn().catch((e) => this.reportError(e));
    }
    this.audio.setVolume(s.voice.volume);
    this.applyVad();
  }

  /** 상태별 음성 구간 검출 설정 */
  private applyVad() {
    const v = this.settings.voice;
    const profile = (this.settings as any)._profile ?? {};
    const ratio = sensitivityRatio(v.micSensitivity);
    // 느리게 말하는 사용자는 짧은 멈춤 판단을 늦춘다 (목소리 등록 결과 반영)
    const quick = Math.round(Math.min(2000, Math.max(700, profile.quickSilenceMs ?? 900)));
    if (this.state === 'standby') {
      this.ep.setOptions({ ratio, pauseSeconds: 0.8, quickSilenceMs: 999999, maxUtteranceSec: 6, minSpeechMs: 200 });
      this.ep.thresholdBoost = 1;
    } else if (this.state === 'speaking') {
      // 자비스 음성이 마이크로 들어와도 오인식하지 않도록 임계값을 높임.
      // 끼어들기("자비스, 그만")는 짧으므로 0.8초만 조용하면 끝난 것으로 보고 바로 알아듣는다 (10초 대기 없이)
      this.ep.setOptions({ ratio, pauseSeconds: 0.8, quickSilenceMs: 999999, maxUtteranceSec: 8, minSpeechMs: 380 });
      this.ep.thresholdBoost = v.echoCancellation ? 2.5 : 4;
    } else {
      this.ep.setOptions({ ratio, pauseSeconds: v.pauseSeconds, quickSilenceMs: quick, maxUtteranceSec: 60, minSpeechMs: 220 });
      this.ep.thresholdBoost = 1;
    }
  }

  // ---------------- 마이크 ----------------
  async micOn() {
    if (this.state === 'stopped') this.state = 'off';
    await this.audio.startMic({ echoCancellation: this.settings.voice.echoCancellation, noiseSuppression: this.settings.voice.noiseSuppression, deviceId: this.pcMic ? this.settings.desktop?.micDeviceId || undefined : undefined });
    void this.detectOutput(); // 마이크 권한을 받은 뒤라 장치 이름을 읽을 수 있음
    this.ep.reset();
    if (this.state === 'off') this.setState(this.wakeWordEnabled ? 'standby' : 'listening');
    this.emit('mic', true);
  }
  /**
   * 절전·화면 잠금·화면 꺼짐에서 돌아왔을 때: 마이크를 다시 열고(장치가 바뀌거나 끊겼을 수 있음),
   * 서버에 음성 인식 엔진이 살아 있는지 확인을 부탁한다. 마이크가 꺼져 있었으면 켜지 않는다.
   */
  async resumeAfterSleep() {
    const wasOn = this.audio.micOn;
    this.emit('resume', { wasOn });
    if (wasOn) {
      this.micOff();
      await this.micOn();
    }
    await this.api.resume().catch(() => {});
  }

  micOff() {
    this.audio.stopMic();
    this.ep.reset();
    this.clearIdle();
    if (this.state === 'standby' || this.state === 'listening') this.setState('off');
    this.emit('mic', false);
  }

  // ---------------- 오디오 프레임 처리 ----------------
  private onFrame(f: Float32Array) {
    const events = this.ep.push(f);
    for (const e of events) {
      if (this.recorder) { this.recorder(e); continue; }
      if (!this.conversationEnabled) continue;
      this.handleVad(e);
    }
  }

  private handleVad(e: VadEvent) {
    const st = this.state;
    if (e.type === 'speech-start') {
      this.lastSpeechStartAt = Date.now();
      this.clearIdle();
      this.checkpointSeq++;
      if (st === 'speaking' && this.greeting) {
        // 짧은 인사 중에 사용자가 이어서 말함 → 인사를 멈추고 그 말을 듣는다
        this.generation++;
        this.interruptSpeech();
        this.setState('listening');
      } else if (st === 'speaking') {
        // 답변 중: 소리 크기만으로는 끊지 않음 (스피커로 나간 자기 목소리에 끊기던 문제). 말이 끝나면 알아듣고 판단 (checkBarge)
        if (this.bargeEnabled()) this.emit('user-speaking', true);
        return;
      } else if (st === 'thinking') {
        this.cancelThinking();
        this.setState('listening');
      }
      this.emit('user-speaking', true);
      return;
    }
    if (e.type === 'discard') { this.emit('user-speaking', false); return; }
    if (e.type === 'checkpoint') {
      if (st !== 'listening') return;
      // 잠깐 멈춤: 문장이 끝났는지 미리 인식해 보고, 완결 문장이면 바로 처리 (아니면 최대 10초 대기)
      const seq = this.checkpointSeq;
      const wav = this.toWav(e.audio);
      this.api.stt(wav, 'utterance').then((r) => {
        if (seq !== this.checkpointSeq || this.state !== 'listening' || !this.ep.isSpeaking) return;
        this.emit('transcript', { ...r, final: false });
        if (r.text && r.complete) {
          this.ep.reset();
          this.emit('user-speaking', false);
          this.handleUtterance(r.text, r.raw, r.wake);
        } else {
          this.emit('waiting', { seconds: this.settings.voice.pauseSeconds, text: r.text });
        }
      }).catch(() => { /* 최종 인식에서 처리 */ });
      return;
    }
    if (e.type === 'end') {
      this.emit('user-speaking', false);
      if (st === 'speaking' && this.greeting) {
        // 인사 중에 끝난 말 = "자비스" 뒤에 이어서 한 질문 → 인사를 멈추고 그 말을 처리
        this.generation++;
        this.interruptSpeech();
        this.setState('listening');
        return void this.recognizeAndHandle(e.audio);
      }
      if (st === 'speaking') { if (this.bargeEnabled()) void this.checkBarge(e.audio, this.lastSpeechStartAt ?? Date.now()); return; }
      this.checkpointSeq++;
      // "자비스" 확인 중이거나 등장 중에 이어서 한 말은 버리지 않고 보관했다가 바로 처리
      if ((st === 'standby' && this.sttBusy) || st === 'waking') { this.queuedAudio = e.audio; return; }
      if (st === 'standby') return void this.handleWakeCandidate(e.audio);
      if (st === 'listening') return void this.recognizeAndHandle(e.audio);
    }
  }

  private toWav(samples: Float32Array) {
    return encodeWav({ sampleRate: 16000, samples: trimTrailingSilence(samples, 16000, this.ep.threshold, 350) });
  }

  private async handleWakeCandidate(audio: Float32Array) {
    if (!this.wakeWordEnabled || this.sttBusy || audio.length < 16000 * 0.3) return;
    this.sttBusy = true;
    this.wakeChecks++;
    try {
      // 긴 소리(TV, 대화)는 앞부분만 호출어 확인에 보낸다: "자비스"는 말의 맨 앞에 오기 때문 (인식 부담 감소)
      const trimmed = trimTrailingSilence(audio, 16000, this.ep.threshold, 350);
      const long = trimmed.length > 16000 * WAKE_PREFIX_SEC;
      const probe = long ? trimmed.subarray(0, 16000 * WAKE_PREFIX_SEC) : trimmed;
      const r = await this.api.stt(encodeWav({ sampleRate: 16000, samples: probe }), 'wake');
      if (r.wake.found && this.state === 'standby') {
        this.emit('transcript', { ...r, final: true });
        if (long) {
          // "자비스, 오늘 날씨 알려줘"를 한 번에 말한 경우: 전체 말을 다시 정확히 인식해서 처리
          this.queuedAudio = audio;
          await this.wake('');
        } else {
          await this.wake(r.wake.rest);
        }
      } else {
        this.queuedAudio = null; // 호출이 아니었으면 이어진 말도 버림
      }
    } catch (err) {
      this.reportError(err);
    } finally { this.sttBusy = false; }
  }

  private async recognizeAndHandle(audio: Float32Array) {
    const gen = this.generation;
    this.setState('thinking', '인식 중…');
    try {
      const r = await this.api.stt(this.toWav(audio), 'utterance');
      if (gen !== this.generation) return;
      this.emit('transcript', { ...r, final: true });
      if (!r.text) { this.setState('listening'); this.startIdle(); return; }
      await this.handleUtterance(r.text, r.raw, r.wake);
    } catch (err) {
      this.reportError(err);
      if (gen === this.generation && this.state === 'thinking') { this.setState('listening'); this.startIdle(); }
    }
  }

  // ---------------- 호출 / 대기 ----------------
  /** 자비스 등장. rest가 있으면 인사 없이 바로 처리 ("자비스 날씨 알려줘") */
  async wake(rest = '') {
    if (this.state === 'stopped') this.state = 'off';
    if (!this.audio.micOn) { try { await this.micOn(); } catch (e) { this.reportError(e); } }
    this.generation++;
    this.setState('waking');
    this.emit('wake');
    await new Promise((r) => setTimeout(r, 650)); // 로고 확대/발광 연출 시간
    if (rest && rest.replace(/\s/g, '').length >= 2) {
      this.queuedAudio = null;
      await this.handleUtterance(rest, rest);
      return;
    }
    // "자비스" 직후 바로 이어서 말했다면 인사 없이 그 말에 답한다
    if (this.queuedAudio) {
      const queued = this.queuedAudio;
      this.queuedAudio = null;
      this.setState('listening');
      return this.recognizeAndHandle(queued);
    }
    // 인사("네, 말씀하세요") 중에는 사용자가 바로 이어 말하는 것이 자연스러움 → 말소리가 나면 인사를 끊고 듣는다 (끼어들기 설정과 무관)
    this.greeting = true;
    try { await this.speak(this.settings.voice.greeting); } finally { this.greeting = false; }
    if (this.state === 'speaking') this.setState('listening');
    this.startIdle();
  }
  private greeting = false;

  standby(spoken = true) {
    this.generation++;
    this.cancelThinking();
    this.interruptSpeech();
    this.clearIdle();
    this.ep.reset();
    this.setState(this.audio.micOn ? (this.wakeWordEnabled ? 'standby' : 'off') : 'off');
    this.emit('sleep', { spoken });
  }

  /** 긴급 정지: 마이크와 음성 출력 즉시 중단 */
  emergencyStop() {
    this.generation++;
    this.cancelThinking();
    this.interruptSpeech();
    this.clearIdle();
    this.audio.stopMic();
    this.ep.reset();
    this.state = 'stopped';
    this.emit('state', { state: 'stopped', label: STATE_LABEL.stopped });
    this.emit('mic', false);
    this.emit('sleep', { spoken: false });
  }

  private startIdle() {
    this.clearIdle();
    if (!this.settings.voice.continuousConversation) { this.standby(); return; }
    this.idleTimer = window.setTimeout(() => {
      if (this.state === 'listening' && !this.ep.isSpeaking && this.wakeWordEnabled) this.standby();
    }, this.settings.voice.idleToStandbySeconds * 1000);
  }
  private clearIdle() { if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; } }

  // ---------------- 발화 처리 ----------------
  async handleUtterance(text: string, raw = text, wake?: { found: boolean; rest: string }) {
    // 대화 중에 다시 "자비스"라고 부른 경우: 이름만 불렀으면 짧게 대답, 뒤에 말이 있으면 그 말만 처리
    if (wake?.found && this.state !== 'standby') {
      const rest = wake.rest.trim();
      if (rest.replace(/\s/g, '').length < 2) {
        this.emit('wake');
        await this.speak('네, 듣고 있습니다.');
        this.setState('listening');
        this.startIdle();
        return;
      }
      text = rest;
    }
    // 자비스 자신의 목소리가 다시 들어온 경우 무시
    const startedAt = this.lastSpeechStartAt !== null && Date.now() - this.lastSpeechStartAt < 60000 ? this.lastSpeechStartAt : Date.now();
    this.lastSpeechStartAt = null;
    if (isSelfEcho(text, this.echoCandidates(startedAt))) {
      this.emit('ignored', { text, reason: '자비스 자신의 음성' });
      this.setState('listening');
      this.startIdle();
      return;
    }
    // 알람이 울린 직후: "5분 뒤에 다시", "그만" (1분 안)
    const ring = this.ringing;
    if (ring && Date.now() - ring.ts < 60000) {
      const ar = parseAlarmResponse(text);
      if (ar) { this.ringing = null; return this.answerAlarm(ring, ar).catch((e) => { this.reportError(e); return this.reply('처리하지 못했습니다.'); }); }
    }
    // "메모장을 열까요?" 같은 확인에 대한 대답 (30초 안)
    const pa = this.pendingAction;
    this.pendingAction = null;
    if (pa && Date.now() - pa.ts < 30000) {
      const yn = parseYesNo(text);
      if (yn === true) { try { await pa.run(); } catch (e) { this.reportError(e); await this.reply('죄송합니다. 처리하지 못했습니다.'); } return; }
      if (yn === false) return this.reply('알겠습니다. 취소했습니다.');
    }
    // "혹시 ○○라고 하셨나요?"에 대한 대답 (30초 안)
    const pc = this.pendingConfirm;
    this.pendingConfirm = null;
    if (pc && Date.now() - pc.ts < 30000) {
      const yn = parseYesNo(text);
      if (yn === true) {
        // 사용자가 확인한 교정만 발음 사전에 저장
        const saved: string[] = [];
        for (const p of pc.pairs) {
          try { await this.api.addDictionary(p.heard, p.intended); saved.push(`${p.heard}는 ${p.intended}`); } catch (e) { this.reportError(e); }
        }
        this.emit('learned', pc.pairs);
        if (saved.length) await this.speak(`알겠습니다. 앞으로 ${saved.join(', ')}로 알아듣겠습니다.`);
        this.lastHeard = null;
        this.lastUserText = pc.text;
        return this.ask(pc.text);
      }
      if (yn === false) {
        this.lastHeard = null;
        await this.speak('죄송합니다. 천천히 한 번만 더 말씀해 주시겠어요?');
        this.setState('listening');
        this.startIdle();
        return;
      }
    }
    const cmd = parseCommand(text);
    if (cmd) return this.runCommand(cmd, text);
    // 음성으로 설정 바꾸기 ("글씨 크게", "대기 시간 15초로") / 사용법 안내
    const setCmd = parseSettingCommand(text);
    if (setCmd) {
      if (setCmd.kind === 'guide') return this.reply(GUIDE_TEXT);
      try { this.applySettings(await this.api.saveSettings({ [setCmd.section]: setCmd.patch } as any)); } catch (err) { this.reportError(err); return this.reply('설정을 바꾸지 못했습니다.'); }
      return this.reply(setCmd.say);
    }
    // 개인 기억 명령 ("내 이름은 ○○야 기억해", "내 기억 알려줘")
    const mem = parseMemoryIntent(text);
    if (mem) return this.runMemory(mem).catch((e) => { this.reportError(e); return this.reply(e instanceof Error ? e.message : '처리하지 못했습니다.'); });
    // 날짜/시간, 알람/타이머, 메모, 프로그램 열기는 AI 없이 바로 처리
    const intent = parseAssistantIntent(text);
    if (intent) {
      this.lastHeard = { text, ts: Date.now() };
      return this.runAssistant(intent).catch((e) => { this.reportError(e); return this.reply(e instanceof Error ? e.message : '처리하지 못했습니다.'); });
    }
    // 거의 같은 말을 곧바로 다시 했다면 처음 말을 잘못 알아들은 것 → 확인 질문
    const prev = this.lastHeard;
    this.lastHeard = { text, ts: Date.now() };
    if (prev && Date.now() - prev.ts < 30000 && this.settings.voice.pronunciationCorrection) {
      const pairs = detectRepeatMisrecognition(prev.text, text);
      if (pairs) {
        this.pendingConfirm = { text, pairs, ts: Date.now() };
        this.emit('confirm', { text, pairs });
        await this.speak(`혹시 ${text}라고 하셨나요?`);
        // 확인 질문에는 사용자 문장이 들어 있으므로, 사용자가 같은 말로 대답해도 자체 음성으로 오인하지 않게 제외
        this.recentSpeech = this.recentSpeech.filter((s) => !s.text.startsWith('혹시 '));
        this.setState('listening');
        this.startIdle();
        return;
      }
    }
    this.lastUserText = text;
    const fact = detectPersonalFact(text);
    const gen = this.generation;
    await this.ask(text);
    // 자기 이야기를 했으면 답변 뒤에 "기억해 둘까요?"라고 묻는다 (자동 저장하지 않음)
    if (fact && this.state === 'listening' && this.generation === gen + 1) {
      const known = await this.api.memories().catch(() => [] as any[]);
      if (!known.some((m: any) => m.text === fact)) {
        this.emit('memory-offer', fact);
        await this.confirmThen('방금 말씀하신 내용을 기억해 둘까요?', async () => { await this.api.addMemory(fact, 1); await this.reply('기억해 두겠습니다.'); });
      }
    }
    void raw;
  }

  async ask(text: string, mode?: 'easier') {
    const gen = ++this.generation;
    this.cancelThinking();
    this.setState('thinking');
    this.emit('user-text', text);
    const ac = new AbortController();
    this.chatAbort = ac;
    let first = true;
    // 첫 문장이 늦으면 "잠시만요"를 먼저 말한다 (설정: ai.waitPhraseMs, 0이면 끔)
    const waitMs = this.settings.ai?.waitPhraseMs ?? 0;
    const waitTimer = waitMs > 0 ? setTimeout(() => { if (first && gen === this.generation) { this.emit('wait-phrase', WAIT_PHRASE); this.enqueueSpeech(WAIT_PHRASE, gen); } }, waitMs) : null;
    try {
      const reply = await this.api.chat(text, (sentence) => {
        if (gen !== this.generation) return;
        if (first && waitTimer) clearTimeout(waitTimer);
        this.emit('reply-sentence', sentence);
        // 첫 문장이 오자마자 말하기 시작 (빠른 응답)
        this.enqueueSpeech(sentence, gen);
        if (first) { first = false; }
      }, ac.signal, mode);
      if (gen !== this.generation) return;
      this.lastReply = reply;
      this.emit('reply', reply);
      await this.speakQueue;
      if (gen !== this.generation) return;
      this.setState('listening');
      this.startIdle();
    } catch (err: any) {
      if (gen !== this.generation || err?.name === 'AbortError') return;
      this.reportError(err);
      const msg = err instanceof ApiError && err.status === 503 ? err.message : '죄송합니다. 답변을 만드는 중에 문제가 생겼습니다.';
      await this.speak(msg.split('(')[0]);
      this.setState('listening');
      this.startIdle();
    } finally {
      if (waitTimer) clearTimeout(waitTimer);
      if (this.chatAbort === ac) this.chatAbort = null;
    }
  }

  private cancelThinking() { this.chatAbort?.abort(); this.chatAbort = null; }

  private async runCommand(cmd: ParsedCommand, text: string) {
    const v = this.settings.voice;
    const say = (s: string) => this.speak(s).then(() => { if (this.state === 'speaking' || this.state === 'thinking') this.setState('listening'); this.startIdle(); });
    this.emit('command', cmd);
    switch (cmd.intent) {
      case 'emergency_stop': this.api.emergencyStop().catch(() => {}); return this.emergencyStop();
      case 'stop_speaking': this.interruptSpeech(); this.setState('listening'); this.startIdle(); return;
      case 'false_wake': {
        const r = await this.api.reportFalseWake().catch(() => ({ logged: false }));
        this.emit('false-wake', r);
        await this.speak(r.logged ? '알겠습니다. 잘못 들은 것으로 기록해 두었습니다. 제어판 호출어 설정에서 고칠 수 있습니다.' : '알겠습니다. 다시 대기하겠습니다.');
        return this.standby();
      }
      case 'standby': await this.speak(`네, 대기하겠습니다. 필요하시면 ${this.wakeWord}${josa(this.wakeWord, '이라고', '라고').slice(this.wakeWord.length)} 불러주세요.`); return this.standby();
      case 'repeat': return say(this.lastReply || '아직 드린 말씀이 없습니다.');
      case 'explain_easier': return this.ask(this.lastUserText || text, 'easier');
      case 'hologram_show': case 'hologram_hide': case 'fullscreen': case 'small':
        this.emit('ui-command', cmd.intent);
        return say(cmd.intent === 'hologram_hide' ? '홀로그램을 숨겼습니다.' : cmd.intent === 'small' ? '작은 화면으로 바꿨습니다.' : cmd.intent === 'fullscreen' ? '전체 화면으로 바꿨습니다.' : '홀로그램을 표시합니다.');
      case 'volume_up': case 'volume_down': {
        const vol = Math.round(Math.min(1, Math.max(0.1, v.volume + (cmd.intent === 'volume_up' ? 0.15 : -0.15))) * 100) / 100;
        await this.saveVoice({ volume: vol });
        return say(`자비스 목소리 크기를 ${Math.round(vol * 100)}퍼센트로 맞췄습니다.`);
      }
      case 'speed_up': case 'speed_down': {
        const sp = Math.round(Math.min(2, Math.max(0.5, v.speed + (cmd.intent === 'speed_up' ? 0.1 : -0.1))) * 10) / 10;
        await this.saveVoice({ speed: sp });
        return say(`말하는 속도를 ${sp}배로 맞췄습니다.`);
      }
      case 'mic_off':
        await this.speak('마이크를 끄겠습니다. 다시 켜려면 화면의 마이크 버튼을 눌러주세요.');
        return this.micOff();
      case 'remember_pronunciation':
        try {
          await this.api.addDictionary(cmd.heard!, cmd.intended!);
          return say(`알겠습니다. 앞으로 ${cmd.heard}라고 들리면 ${cmd.intended}로 이해하겠습니다.`);
        } catch (e) { this.reportError(e); return say('발음 사전에 저장하지 못했습니다.'); }
    }
  }

  /** 말하고 나서 다시 듣기 상태로 */
  private async reply(text: string) {
    await this.speak(text);
    if (this.state !== 'standby' && this.state !== 'off' && this.state !== 'stopped') { this.setState('listening'); this.startIdle(); }
  }

  /** 실행 전에 "응/아니"로 확인받기 */
  private async confirmThen(question: string, run: () => Promise<void>) {
    this.pendingAction = { run, ts: Date.now() };
    await this.reply(question);
  }

  private async runAssistant(i: AssistantIntent) {
    this.emit('assistant', i);
    const timeAnswer = answerTimeIntent(i);
    if (timeAnswer) return this.reply(timeAnswer);
    if (i.kind === 'calc') return this.reply(answerCalc(i));
    switch (i.kind) {
      case 'timer': {
        await this.api.addReminder({ kind: 'timer', label: i.label, ms: i.ms });
        return this.reply(`${formatDurationKo(i.ms)} 뒤에 ${i.label === '타이머' ? '알려드리겠습니다.' : `"${i.label}" 알림을 드리겠습니다.`}`);
      }
      case 'alarm': {
        await this.api.addReminder({ kind: 'alarm', label: i.label, due: i.at, repeat: i.repeat || undefined });
        if (i.repeat) {
          const next = new Date(i.at);
          const days = Math.round((new Date(i.at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
          const nextWord = days === 0 ? '오늘' : days === 1 ? '내일' : `${next.getMonth() + 1}월 ${next.getDate()}일`;
          return this.reply(`${describeRepeat(i.repeat)} ${formatTimeKo(next)}에 "${i.label}" 알람을 맞췄습니다. 처음 울리는 때는 ${nextWord} ${formatTimeKo(next)}입니다.`);
        }
        const days = Math.round((new Date(i.at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
        const dayWord = days === 0 ? '오늘' : days === 1 ? '내일' : days === 2 ? '모레' : `${new Date(i.at).getMonth() + 1}월 ${new Date(i.at).getDate()}일`;
        return this.reply(`${dayWord} ${formatTimeKo(new Date(i.at))}에 "${i.label}" 알림을 맞췄습니다.`);
      }
      case 'memo_add':
        await this.api.addMemo(i.text);
        return this.reply(`메모했습니다. ${i.text}`);
      case 'memo_read': {
        const memos = await this.api.memos();
        if (!memos.length) return this.reply('저장된 메모가 없습니다.');
        const list = memos.slice(-10).map((m: any, k: number) => `${k + 1}번, ${m.text}.`).join(' ');
        return this.reply(`메모가 ${memos.length}개 있습니다. ${list}`);
      }
      case 'memo_clear': {
        const memos = await this.api.memos();
        if (!memos.length) return this.reply('지울 메모가 없습니다.');
        return this.confirmThen(`메모 ${memos.length}개를 모두 지울까요?`, async () => { await this.api.clearMemos(); await this.reply('메모를 모두 지웠습니다.'); });
      }
      case 'unsupported':
        return this.reply(i.message);
      case 'reminder_list': {
        if (i.dayOffset !== undefined) return this.reply(answerSchedule(await this.api.reminders(), i.dayOffset));
        const rs = await this.api.reminders();
        if (!rs.length) return this.reply('예약된 알림이 없습니다.');
        const list = rs.slice(0, 8).map((r: any) => `${r.repeat ? describeRepeat(r.repeat) + ' ' : ''}${formatTimeKo(new Date(r.due))} ${r.label}.`).join(' ');
        return this.reply(`알림이 ${rs.length}개 있습니다. ${list}`);
      }
      case 'reminder_clear': {
        const rs = await this.api.reminders();
        if (!rs.length) return this.reply('취소할 알림이 없습니다.');
        return this.confirmThen(`알림 ${rs.length}개를 모두 취소할까요?`, async () => { await this.api.clearReminders(); await this.reply('알림을 모두 취소했습니다.'); });
      }
      case 'open_app': {
        const app = ALLOWED_APPS.find((a) => a.id === i.app)!;
        if (!window.jarvisDesktop) return this.reply('프로그램 열기는 PC에서 말씀해 주세요.');
        return this.confirmThen(`${josa(app.label, '을', '를')} 열까요?`, async () => { await this.api.openApp(app.id); await this.reply(`${josa(app.label, '을', '를')} 열었습니다.`); });
      }
    }
  }

  private async runMemory(i: MemoryIntent) {
    this.emit('memory', i);
    switch (i.kind) {
      case 'mem_add':
        await this.api.addMemory(i.text, 2);
        return this.reply(`알겠습니다. 기억해 두겠습니다. ${i.text}`);
      case 'mem_list': {
        const ms = await this.api.memories();
        if (!ms.length) return this.reply('아직 기억하고 있는 내용이 없습니다.');
        return this.reply(`${ms.length}가지를 기억하고 있습니다. ${ms.slice(0, 10).map((m: any) => m.text + '.').join(' ')}`);
      }
      case 'mem_delete': {
        const m = findMemory(await this.api.memories(), i.query);
        if (!m) return this.reply(`"${i.query}"에 대한 기억을 찾지 못했습니다.`);
        return this.confirmThen(`"${m.text}" 기억을 지울까요?`, async () => { await this.api.deleteMemory(m.id); await this.reply('지웠습니다.'); });
      }
      case 'mem_clear': {
        const ms = await this.api.memories();
        if (!ms.length) return this.reply('지울 기억이 없습니다.');
        return this.confirmThen(`기억 ${ms.length}개를 모두 지울까요?`, async () => { await this.api.clearMemories(); await this.reply('모든 기억을 지웠습니다.'); });
      }
    }
  }

  /** 울린 알람에 대한 대답: 다시 알림 / 끄기 */
  private async answerAlarm(ring: { id: number; label: string; repeat: string }, ar: NonNullable<ReturnType<typeof parseAlarmResponse>>) {
    if (ar.kind === 'snooze') {
      await this.api.snoozeReminder(ring.id, ar.minutes);
      return this.reply(`${ar.minutes}분 뒤에 다시 알려 드리겠습니다.`);
    }
    if (ring.repeat) {
      const next = (await this.api.reminders()).find((x: any) => x.id === ring.id);
      if (next) return this.reply(`알람을 껐습니다. 다음 알람은 ${answerNext(next.due)}입니다.`);
    }
    return this.reply('알람을 껐습니다.');
  }

  /** 알람/타이머 알림: 알림음 → 홀로그램 등장 → 음성 → 1분 동안 "다시"/"그만"을 들음 → 원래 상태로 */
  async announce(r: { id?: number; label: string; kind: string; due: number; repeat?: string }, missed = false) {
    this.emit('reminder', { reminder: r, missed });
    // 알리는 동안에도 "그만" / "5분 뒤에 다시"를 받을 수 있게 바로 기억
    if (r.id !== undefined) this.ringing = { id: r.id, label: r.label, repeat: r.repeat ?? '', ts: Date.now() };
    if (this.state === 'stopped') return; // 긴급 정지 중에는 소리를 내지 않음 (화면 표시만)
    const prev = this.state;
    this.generation++;
    this.cancelThinking();
    this.interruptSpeech();
    this.emit('wake');
    await this.audio.chime().catch(() => {});
    await this.speak(`${missed ? '놓친 알림입니다.' : '알림입니다.'} ${r.label}${r.kind === 'alarm' ? `, ${formatTimeKo(new Date(r.due))}` : ''}`);
    // 호출어 없이 "5분 뒤에 다시" / "그만"이라고 대답할 수 있게 잠시(10초) 듣기
    if (r.id !== undefined && this.audio.micOn) {
      this.setState('listening');
      if (this.ringTimer) clearTimeout(this.ringTimer);
      this.ringTimer = window.setTimeout(() => {
        this.ringTimer = null;
        if (this.state === 'listening' && !this.ep.isSpeaking && (prev === 'standby' || prev === 'off')) this.standby(false);
      }, 10000);
      return;
    }
    if (prev === 'standby' || prev === 'off') this.standby(false);
    else { this.setState('listening'); this.startIdle(); }
  }

  private async saveVoice(patch: Partial<AllSettings['voice']>) {
    try { this.applySettings(await this.api.saveSettings({ voice: patch })); } catch (e) { this.reportError(e); }
  }

  // ---------------- 말하기 ----------------
  private enqueueSpeech(text: string, gen: number) {
    // 다음 문장의 음성을 미리 합성해 두고 순서대로 재생
    const audioP = this.fetchTts(text).catch(() => null);
    const epoch = this.speechEpoch;
    this.speakQueue = this.speakQueue.then(async () => {
      if (gen !== this.generation || epoch !== this.speechEpoch) return;
      await this.playSpeech(text, await audioP, gen);
    });
  }

  /**
   * 말하기. 여러 문장이면 문장마다 음성을 만들어 첫 문장부터 바로 말하고,
   * 말하는 동안 다음 문장을 미리 만든다 (긴 안내도 기다리지 않음. 측정: 7문장 28초, PSOLA
   * 전체 한 번에 950ms → 첫 문장 59ms)
   */
  async speak(text: string, preview?: any): Promise<void> {
    const gen = this.generation;
    const epoch = this.speechEpoch;
    const stale = () => gen !== this.generation || epoch !== this.speechEpoch;
    // 브라우저 내장 음성은 글을 바로 읽으므로 나눌 필요가 없다 (나누면 문장 사이가 끊길 뿐)
    const parts = this.settings.voice.ttsEngine === 'browser' ? [text] : splitSentences(text);
    if (parts.length <= 1) {
      const audio = await this.fetchTts(text, preview).catch(() => null);
      if (stale()) return;
      await this.playSpeech(text, audio, gen);
      return;
    }
    let next: Promise<ArrayBuffer | null> = this.fetchTts(parts[0], preview).catch(() => null);
    for (let i = 0; i < parts.length; i++) {
      const audio = await next;
      if (stale()) return;
      next = i + 1 < parts.length ? this.fetchTts(parts[i + 1], preview).catch(() => null) : Promise.resolve(null);
      // 화면 자막은 처음부터 전체 문장을 보여 주고, 소리만 문장 단위로 이어서 재생
      await this.playSpeech(parts[i], audio, gen, i === 0 ? text : null);
      if (stale()) return;
    }
  }

  private fetchTts(text: string, preview?: any) {
    if (this.settings.voice.ttsEngine === 'browser') return Promise.resolve(null);
    return this.api.tts(text, preview);
  }

  /** display: 화면·상태에 보여 줄 글 (기본은 text, null이면 이미 보여 준 것으로 보고 다시 알리지 않음) */
  private async playSpeech(text: string, wav: ArrayBuffer | null, gen: number, display: string | null = text) {
    if (gen !== this.generation) return;
    const items = splitSentences(text).map((s) => ({ text: s, start: Date.now(), end: Infinity }));
    this.recentSpeech.push(...items);
    this.recentSpeech = this.recentSpeech.slice(-12);
    if (display !== null) {
      this.setState('speaking', display);
      this.emit('speaking', display);
    }
    try {
      if (wav) await this.audio.play(wav);
      else await this.audio.speakBrowser(text, { speed: this.settings.voice.speed, volume: this.settings.voice.volume, deep: this.settings.voice.pitchPreset !== 'natural' });
    } finally {
      const now = Date.now();
      for (const it of items) it.end = now;
    }
  }

  interruptSpeech() {
    this.speechEpoch++;
    this.speakQueue = Promise.resolve();
    this.audio.stopPlayback();
  }

  // ---------------- 녹음 테스트 / 목소리 등록 ----------------
  /** 한 문장 녹음 → 인식 결과 반환. 대화 처리는 잠시 멈춘다. */
  async recordOnce(o: { timeoutMs?: number; pauseSeconds?: number; mode?: 'test' | 'wake-test' } = {}): Promise<{ audio: Float32Array; result: Awaited<ReturnType<JarvisApi['stt']>>; noiseFloor: number; speechRms: number; seconds: number }> {
    if (!this.audio.micOn) await this.micOn();
    this.interruptSpeech();
    const prevOpts = { ...this.ep.opts };
    this.ep.reset();
    this.ep.thresholdBoost = 1;
    this.ep.setOptions({ pauseSeconds: o.pauseSeconds ?? 1.6, quickSilenceMs: 999999, maxUtteranceSec: 20, minSpeechMs: 200 });
    const noiseFloor = this.ep.noiseFloor;
    try {
      const audio = await new Promise<Float32Array>((resolve, reject) => {
        const t = setTimeout(() => { this.recorder = null; reject(new Error('말소리가 들리지 않았습니다. 마이크를 확인하고 다시 시도하세요.')); }, o.timeoutMs ?? 15000);
        this.recorder = (e) => {
          if (e.type === 'speech-start') this.emit('user-speaking', true);
          if (e.type === 'end') { clearTimeout(t); this.recorder = null; this.emit('user-speaking', false); resolve(e.audio); }
        };
      });
      let s = 0, n = 0;
      for (let i = 0; i < audio.length; i++) { const a = Math.abs(audio[i]); if (a > noiseFloor * 2) { s += a * a; n++; } }
      const result = await this.api.stt(this.toWav(audio), o.mode ?? 'test');
      return { audio, result, noiseFloor, speechRms: Math.sqrt(s / Math.max(1, n)), seconds: audio.length / 16000 };
    } finally {
      this.recorder = null;
      this.ep.setOptions(prevOpts);
      this.ep.reset();
      this.applyVad();
    }
  }

  private reportError(err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    this.emit('error', msg);
  }

  getLevels() { return this.audio.levels(); }
}

/** 다음 알람 시각 말하기: "내일 오전 7시" */
function answerNext(due: number): string {
  const days = Math.round((new Date(due).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  const d = new Date(due);
  return `${days === 0 ? '오늘' : days === 1 ? '내일' : days === 2 ? '모레' : `${d.getMonth() + 1}월 ${d.getDate()}일`} ${formatTimeKo(d)}`;
}
