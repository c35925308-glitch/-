// AI 자율 판단 루프: 화면 분석 → 레벨 확인 → HP/EXP 확인 → 몬스터 분석 → 사냥터 비교 → 전략 판단 → 결과 확인 → 전략 개선
import type { AppConfig, DataSource, Decision, EngineStatus, GameSnapshot, GroundRecommendation, RunMode } from '../shared/types';
import type { RgbaImage } from '../core/gauge';
import { ExpTracker, formatMinutes } from '../core/exp';
import { rankGrounds, rankQuests, shouldChangeGround } from '../core/strategy';
import { decide, DecisionThrottle } from '../core/decision';
import { SafetyController } from '../core/safety';
import { effectiveFeatures, MODE_LABELS } from '../core/modes';
import { classifyItem, isRare } from '../core/inventory';
import { askOllama, buildPrompt, ollamaAvailable } from '../core/ollama';
import type { CommandId } from '../core/commands';
import type { AppDb } from './db';
import type { Vision } from './vision';

export interface EngineDeps {
  db: AppDb;
  vision: Vision;
  getConfig: () => AppConfig;
  /** 게임 창 캡처. null이면 창을 찾지 못함 */
  capture: () => Promise<{ frame: RgbaImage; title: string; source: DataSource } | null>;
  gameRunning: () => Promise<boolean>;
  emit: (s: EngineStatus) => void;
  speak: (text: string, priority: number) => void;
  onStopRequested?: (reason: string) => void;
  onScheduledStop?: () => void;
}

export class Engine {
  safety: SafetyController;
  tracker = new ExpTracker();
  last?: GameSnapshot;
  recs: GroundRecommendation[] = [];
  decisions: Decision[] = [];
  private throttle = new DecisionThrottle(60_000);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private lowConf = 0;
  private sessionId: number | null = null;
  private startedAt?: number;
  private lastRecAt = 0;
  private recLevel?: number;
  private prevPerHour?: number;
  private lastExpLogAt = 0;
  private lastPotion?: number;
  private lastOllamaAt = 0;
  private ollamaReady = false;
  private message = '대기 중 - 전체 시작을 누르세요';
  private gameCheckAt = 0;
  private gameUp = false;
  private stoppedByLevel = false;

  constructor(private deps: EngineDeps) {
    this.safety = new SafetyController(deps.getConfig().safety.maxConsecutiveErrors, (s, reason) => {
      this.message = reason || this.message;
      if (s === 'running') this.schedule(50); else this.clearTimer();
      this.emit();
    });
    this.tracker.setTable(deps.db.expTable());
    this.refreshRecommendations(true);
  }

  get mode(): RunMode { return this.deps.getConfig().mode; }

  status(): EngineStatus {
    const cfg = this.deps.getConfig();
    return {
      state: this.safety.state, mode: cfg.mode, startedAt: this.startedAt, lastSnapshot: this.last,
      stats: this.tracker.samples.length ? this.tracker.stats(cfg.targetLevel, this.tracker.samples[this.tracker.samples.length - 1].at) : undefined,
      recommendations: this.recs.slice(0, 5), lastDecisions: this.decisions.slice(0, 30),
      consecutiveErrors: this.safety.consecutiveErrors, ocrReady: this.deps.vision.ocrReady, opencvReady: this.deps.vision.opencvReady,
      ollamaReady: this.ollamaReady, message: this.message,
    };
  }
  private emit() { this.deps.emit(this.status()); }

  // ---------- 제어 ----------
  start(): string {
    if (this.safety.state === 'emergency') return '긴급 정지 상태입니다. 먼저 "긴급 정지 해제"를 누르세요.';
    if (this.safety.state === 'error') this.safety.fire('reset', '오류 해제');
    const cfg = this.deps.getConfig();
    if (!this.sessionId) this.sessionId = this.deps.db.startSession(cfg.mode, this.last?.digimonLevel ?? null, this.last?.expPercent ?? null);
    this.startedAt ??= Date.now();
    this.stoppedByLevel = false;
    this.safety.fire(this.safety.state === 'paused' ? 'resume' : 'start', `${MODE_LABELS[cfg.mode]} 시작`);
    this.log({ at: Date.now(), priority: 3, category: 'info', action: 'continue', message: `${MODE_LABELS[cfg.mode]} 시작 (목표 Lv.${cfg.targetLevel})`, by: 'rule' });
    void this.checkOllama();
    return this.message;
  }
  pause(reason = '사용자 일시정지'): string { this.safety.fire('pause', reason); this.emit(); return reason; }
  resume(): string { if (!this.safety.fire('resume', '다시 시작')) return this.start(); return '다시 시작합니다'; }
  emergencyStop(reason = '긴급 정지'): string {
    this.safety.fire('emergency', reason);
    this.clearTimer();
    this.log({ at: Date.now(), priority: 1, category: 'safety', action: 'emergency', message: reason, by: 'rule' });
    this.endSession();
    this.deps.db.flush();
    return reason;
  }
  resetEmergency(): string { this.safety.fire('reset', '긴급 정지 해제 - 대기 상태'); this.emit(); return '긴급 정지를 해제했습니다'; }
  stop(reason = '작업 종료'): void { this.safety.fire('stop', reason); this.endSession(); this.emit(); }

  private endSession() {
    if (this.sessionId) { this.deps.db.endSession(this.sessionId, this.last?.digimonLevel ?? null, this.last?.expPercent ?? null); this.sessionId = null; }
  }
  private clearTimer() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
  private schedule(ms: number) { this.clearTimer(); this.timer = setTimeout(() => void this.tick(), ms); }

  // ---------- 루프 ----------
  async tick(): Promise<GameSnapshot | null> {
    if (this.busy) return null;
    if (this.safety.state !== 'running') return null;
    this.busy = true;
    const cfg = this.deps.getConfig();
    let next = cfg.capture.intervalMs;
    try {
      this.checkSchedule(cfg);
      if (Date.now() - this.gameCheckAt > 5000) { this.gameUp = await this.deps.gameRunning(); this.gameCheckAt = Date.now(); }
      const cap = this.gameUp || cfg.game.processNames.length === 0 ? await this.deps.capture() : null;
      let snap: GameSnapshot;
      if (!cap) {
        snap = { at: Date.now(), gameRunning: this.gameUp, windowFound: false, items: [], questLines: [], dead: false, disconnected: false, confidence: 0, fieldConfidence: {}, source: 'GAME_OCR', notes: [] };
      } else {
        snap = await this.deps.vision.analyze(cap.frame, cfg, { gameRunning: true, windowFound: true, windowTitle: cap.title, source: cap.source }, this.last);
      }
      this.lowConf = snap.windowFound && snap.confidence < cfg.safety.minConfidence ? this.lowConf + 1 : 0;
      if (this.lowConf > 0 && this.lowConf < cfg.safety.reanalyzeTries) next = Math.min(next, 400); // 빠르게 재분석
      this.ingest(snap, cfg);
      this.safety.reportOk();
    } catch (e) {
      this.deps.db.logError('engine.tick', e);
      const r = this.safety.reportError((e as Error).message);
      this.message = r === 'stopped' ? `오류가 반복되어 안전 정지했습니다: ${(e as Error).message}` : `오류 - 다시 시도합니다 (${this.safety.consecutiveErrors}회)`;
      if (r === 'stopped') this.deps.speak('오류가 반복되어 안전 정지했습니다', 1);
      next = Math.min(10_000, cfg.capture.intervalMs * 2 ** this.safety.consecutiveErrors);
    } finally {
      this.busy = false;
    }
    this.emit();
    if (this.safety.state === 'running') this.schedule(next);
    return this.last ?? null;
  }

  /** 분석 결과 반영 (테스트에서 직접 호출 가능) */
  ingest(snap: GameSnapshot, cfg = this.deps.getConfig()): Decision[] {
    const features = effectiveFeatures(cfg.mode, cfg.features);
    const prevLevel = this.last?.digimonLevel;
    const reliable = snap.windowFound && snap.confidence >= cfg.safety.minConfidence;
    if (reliable && snap.digimonLevel !== undefined && snap.expPercent !== undefined) {
      const accepted = this.tracker.add({ at: snap.at, level: snap.digimonLevel, expPercent: snap.expPercent });
      if (accepted && (snap.at - this.lastExpLogAt > 30_000 || snap.digimonLevel !== prevLevel)) {
        this.deps.db.logExp(snap.at, this.sessionId, snap.digimonLevel, snap.expPercent, snap.mapName ?? null, snap.target?.name ?? null, snap.source);
        this.lastExpLogAt = snap.at;
      }
    }
    if (reliable && features.loot) for (const it of snap.items) this.deps.db.logItem(snap.at, it, classifyItem(it), isRare(it, cfg.rareItemKeywords), snap.mapName ?? null, snap.source);
    if (reliable && snap.potions !== undefined && snap.potions !== this.lastPotion) { this.deps.db.logPotion(snap.at, snap.potions); this.lastPotion = snap.potions; }

    const stats = this.tracker.samples.length >= 2 ? this.tracker.stats(cfg.targetLevel, snap.at) : undefined;
    const levelChanged = !!(snap.digimonLevel && this.recLevel !== snap.digimonLevel);
    if (levelChanged || snap.at - this.lastRecAt > 60_000) this.refreshRecommendations(false, snap);
    // 장기(30분) 평균 효율을 기준선으로, 최근 10분 효율이 크게 떨어지면 사냥터 변경 검토
    const longSlope = this.tracker.slope(snap.at - 30 * 60_000);
    this.prevPerHour = longSlope ? longSlope * 60 : undefined;
    const qPending = features.quest ? snap.questLines.filter((l) => l.endsWith('완료')).length : 0;

    const ds = decide({
      snapshot: snap, config: { ...cfg, features }, stats, recommendations: this.recs, lowConfidenceStreak: this.lowConf, previousLevel: prevLevel,
      previousPerHourPct: this.prevPerHour, mode: cfg.mode, questPending: qPending,
    });
    if (snap.windowFound) this.last = snap;
    else if (this.last) this.last = { ...this.last, windowFound: false, gameRunning: snap.gameRunning, at: snap.at };
    else this.last = snap;

    for (const d of ds) {
      if (this.throttle.pass(d, snap.at)) {
        this.log(d);
        if (cfg.features.voiceAlerts && cfg.voice.ttsEnabled && (d.action === 'alert' || d.action === 'stop' || d.action === 'pause' || d.priority <= 2)) this.deps.speak(d.message, d.priority);
      }
    }
    const top = ds[0];
    this.message = top?.message ?? this.message;
    if (top?.action === 'pause') this.safety.fire('pause', top.message);
    if (top?.action === 'stop' && !this.stoppedByLevel) {
      this.stoppedByLevel = true;
      this.stop(top.message);
      this.deps.onStopRequested?.(top.message);
    }
    if (cfg.features.ollama && snap.at - this.lastOllamaAt > 90_000 && reliable) { this.lastOllamaAt = snap.at; void this.consultOllama(snap, stats, ds); }
    return ds;
  }

  refreshRecommendations(initial: boolean, snap?: GameSnapshot) {
    const lvl = snap?.digimonLevel ?? this.last?.digimonLevel ?? this.deps.db.digimons().find((d) => d.active)?.level;
    if (!lvl) { if (initial) this.recs = []; return; }
    const cfg = this.deps.getConfig();
    const hp = snap?.hp?.ratio ?? 1;
    const lowPotion = snap?.potions !== undefined && snap.potions <= cfg.safety.potionLowCount;
    const tol = hp < cfg.safety.hpAlertRatio || lowPotion ? 0.35 : 0.6;
    const prevTop = this.recs[0]?.ground.id;
    this.recs = rankGrounds(lvl, this.deps.db.grounds(), this.deps.db.monsters(), { riskTolerance: tol });
    const changed = this.recLevel !== undefined && this.recLevel !== lvl;
    this.recLevel = lvl; this.lastRecAt = snap?.at ?? Date.now();
    if (changed && this.recs[0] && this.recs[0].ground.id !== prevTop) {
      const why = shouldChangeGround(0, undefined, true).reason;
      this.log({ at: Date.now(), priority: 4, category: 'efficiency', action: 'recommend', message: `${why}: ${this.recs[0].ground.name}`, detail: this.recs[0].reasons.join(' / '), by: 'rule' });
    }
  }

  private log(d: Decision) {
    this.decisions.unshift(d);
    if (this.decisions.length > 200) this.decisions.length = 200;
    try { this.deps.db.logDecision(d); } catch { /* 기록 실패는 무시 */ }
  }

  private async checkOllama() {
    const cfg = this.deps.getConfig();
    if (!cfg.features.ollama) { this.ollamaReady = false; return; }
    const r = await ollamaAvailable(cfg.ollama.url);
    this.ollamaReady = r.ok && r.models.some((m) => m === cfg.ollama.model || m.startsWith(cfg.ollama.model + ':') || cfg.ollama.model.startsWith(m));
    if (r.ok && !this.ollamaReady) this.message = `Ollama 모델 ${cfg.ollama.model}이 없습니다. 명령 프롬프트에서 "ollama pull ${cfg.ollama.model}"을 실행하세요.`;
  }
  private async consultOllama(snap: GameSnapshot, stats: ReturnType<ExpTracker['stats']> | undefined, ds: Decision[]) {
    const cfg = this.deps.getConfig();
    if (!this.ollamaReady) return;
    try {
      const d = await askOllama(cfg.ollama.url, cfg.ollama.model, buildPrompt(snap, stats, this.recs, cfg.targetLevel, ds), cfg.ollama.timeoutMs);
      if (d) { this.log(d); this.emit(); }
    } catch (e) { this.deps.db.logError('ollama', e); }
  }

  private checkSchedule(cfg: AppConfig) {
    if (!cfg.schedule.stopAt) return;
    const [h, m] = cfg.schedule.stopAt.split(':').map(Number);
    const now = new Date();
    if (now.getHours() === h && now.getMinutes() === m) {
      this.stop(`예약 종료 시각 ${cfg.schedule.stopAt}`);
      this.deps.speak('예약된 시간이 되어 작업을 종료합니다', 2);
      this.deps.onScheduledStop?.();
    }
  }

  // ---------- 명령 ----------
  command(id: CommandId): string {
    const cfg = this.deps.getConfig();
    const s = this.last;
    const st = this.tracker.samples.length >= 2 ? this.tracker.stats(cfg.targetLevel, this.tracker.samples[this.tracker.samples.length - 1].at) : undefined;
    switch (id) {
      case 'level': return s?.digimonLevel ? `디지몬 레벨 ${s.digimonLevel}${s.tamerLevel ? `, 테이머 레벨 ${s.tamerLevel}` : ''}입니다. 목표는 ${cfg.targetLevel}입니다.` : '아직 레벨을 읽지 못했습니다. 분석을 시작하세요.';
      case 'exp': return s?.expPercent !== undefined ? `경험치 ${s.expPercent.toFixed(2)}%. ${st ? `시간당 ${st.perHourPct.toFixed(1)}%, 목표까지 ${formatMinutes(st.etaMinutes)}${st.etaEstimated ? ' (추정)' : ''}.` : '속도는 계산 중입니다.'}` : '경험치를 아직 읽지 못했습니다.';
      case 'ground': { const r = this.recs[0]; return r ? `추천 사냥터는 ${r.ground.name}, 추천 몬스터는 ${r.bestMonster?.name ?? '없음'}입니다.${r.ground.source === 'SAMPLE' ? ' 예시 데이터이니 실제 자료로 교체하세요.' : ''}` : '현재 레벨을 알아야 추천할 수 있습니다.'; }
      case 'potion': return s?.potions !== undefined ? `물약 ${s.potions}개${s.potions <= cfg.safety.potionLowCount ? ', 부족합니다. 보충하세요.' : ' 남았습니다.'}` : '물약 수량을 아직 읽지 못했습니다.';
      case 'quest': case 'daily': {
        const qs = rankQuests(s?.digimonLevel ?? 1, this.deps.db.quests()).filter((q) => (id === 'daily' ? q.daily : true));
        return qs.length ? `진행 가능한 ${id === 'daily' ? '일일 ' : ''}퀘스트 ${qs.length}개. 가장 효율 좋은 것은 ${qs[0].name}입니다.` : '진행 가능한 퀘스트가 없습니다.';
      }
      case 'stats': return st ? `이번 세션 경험치 ${st.sessionGainPct.toFixed(1)}%, 레벨업 ${st.levelUps}회, 사냥 ${st.huntMinutes}분.` : '통계를 계산할 기록이 아직 없습니다.';
      case 'start': return this.start();
      case 'resume': return this.resume();
      case 'pause': return this.pause('음성 명령으로 일시정지');
      case 'emergency': return this.emergencyStop('음성 명령 긴급 정지');
      case 'exit': this.stop('전체 종료'); return '전체 종료합니다.';
    }
  }
}
