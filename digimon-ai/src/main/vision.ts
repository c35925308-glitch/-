// 게임 화면 분석: 영역 자르기 → OpenCV 전처리 → Tesseract OCR → 수치 해석 → 신뢰도 계산
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { AppConfig, DataSource, GameSnapshot, RoiKey } from '../shared/types';
import type { RgbaImage } from '../core/gauge';
import { countDots, meanBrightness, meanSaturation, measureGauge, skillSlotsReady } from '../core/gauge';
import { crop, encodePng, preprocessForOcr, roiToPixels, toRgba } from '../core/image';
import {
  confidenceOf, detectDeath, detectDisconnect, parseExpPercent, parseFraction, parseItemLines, parseLevel, parsePotionCount, parseQuestLines, parseTarget,
} from '../core/ocrParse';

const req = createRequire(__filename);

type TWorker = { recognize: (img: Buffer) => Promise<{ data: { text: string; confidence: number } }>; setParameters: (p: Record<string, string>) => Promise<unknown>; terminate: () => Promise<unknown> };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cv = any;

export interface VisionInit { tessdataDir: string; cacheDir: string; useOpenCv: boolean }

export class Vision {
  private textWorker: TWorker | null = null;
  private numWorker: TWorker | null = null;
  private cv: Cv | null = null;
  ocrReady = false;
  opencvReady = false;
  initError = '';
  private tick = 0;
  private lastSeenLines = new Set<string>();
  /** 마지막으로 읽은 채팅 영역 OCR 원문 (진단용) */
  lastChatText = '';

  async init(o: VisionInit): Promise<void> {
    if (o.useOpenCv) {
      try {
        // OpenCV(emscripten)가 등록하는 전역 오류 처리기는 Electron 메인 프로세스를 멈추게 하므로 로드 후 제거
        const before = new Set([...process.listeners('uncaughtException'), ...process.listeners('unhandledRejection')]);
        let cv = req('@techstark/opencv-js');
        for (const ev of ['uncaughtException', 'unhandledRejection'] as const) for (const l of process.listeners(ev as 'uncaughtException')) if (!before.has(l)) process.removeListener(ev as 'uncaughtException', l);
        if (cv instanceof Promise) cv = await cv;
        else if (!cv.Mat) await new Promise<void>((r) => { cv.onRuntimeInitialized = () => r(); });
        this.cv = cv; this.opencvReady = true;
      } catch (e) { this.initError += `OpenCV 로드 실패: ${(e as Error).message}. `; }
    }
    try {
      if (!existsSync(o.tessdataDir)) throw new Error(`OCR 언어 데이터 폴더가 없습니다: ${o.tessdataDir}`);
      mkdirSync(o.cacheDir, { recursive: true });
      const { createWorker } = req('tesseract.js') as { createWorker: (l: string, oem: number, opt: Record<string, unknown>) => Promise<TWorker> };
      // Electron 안에서는 tesseract.js가 언어 경로를 URL로 취급하므로, 압축을 푼 언어 데이터를 캐시 폴더에 두고
      // 캐시 읽기 전용 모드로 불러온다 (완전 오프라인, 인터넷 접속 없음)
      for (const code of ['kor', 'eng']) {
        const dst = join(o.cacheDir, code + '.traineddata');
        const src = join(o.tessdataDir, code + '.traineddata.gz');
        if (!existsSync(src)) throw new Error(`OCR 언어 데이터가 없습니다: ${src}`);
        if (!existsSync(dst) || statSync(dst).mtimeMs < statSync(src).mtimeMs) writeFileSync(dst, gunzipSync(readFileSync(src)));
      }
      let workerErr = '';
      const opt = { cachePath: o.cacheDir, cacheMethod: 'readOnly', langPath: o.tessdataDir, logger: () => {}, errorHandler: (e: unknown) => { workerErr = String(e); } };
      const withTimeout = <T,>(p: Promise<T>, what: string) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`${what} 시간 초과 ${workerErr}`)), 90_000))]);
      this.textWorker = await withTimeout(createWorker('kor+eng', 1, opt), '한국어 OCR 준비');
      await this.textWorker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      this.numWorker = await withTimeout(createWorker('eng', 1, opt), '숫자 OCR 준비');
      await this.numWorker.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789/.,%:LlVv ' });
      this.ocrReady = true;
    } catch (e) { this.initError += `OCR 준비 실패: ${(e as Error).message}`; }
  }

  async dispose() {
    await Promise.allSettled([this.textWorker?.terminate(), this.numWorker?.terminate()]);
    this.textWorker = this.numWorker = null; this.ocrReady = false;
  }

  /** OCR용 이미지 만들기: OpenCV 사용 가능하면 확대(Cubic)+Otsu 이진화, 아니면 순수 JS */
  prepare(img: RgbaImage, scale = 3): Buffer {
    if (this.cv) {
      const cv = this.cv;
      const src = cv.matFromImageData({ data: new Uint8ClampedArray(toRgba(img)), width: img.width, height: img.height });
      const gray = new cv.Mat(), big = new cv.Mat(), bin = new cv.Mat();
      try {
        cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
        cv.resize(gray, big, new cv.Size(img.width * scale, img.height * scale), 0, 0, cv.INTER_CUBIC);
        const mean = cv.mean(big)[0];
        cv.threshold(big, bin, 0, 255, (mean < 128 ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY) + cv.THRESH_OTSU);
        return encodePng(bin.cols, bin.rows, new Uint8Array(bin.data), 1);
      } finally { src.delete(); gray.delete(); big.delete(); bin.delete(); }
    }
    const p = preprocessForOcr(img, scale);
    return encodePng(p.width, p.height, p.gray, 1);
  }

  async ocr(img: RgbaImage, numeric: boolean): Promise<{ text: string; confidence: number }> {
    const w = numeric ? this.numWorker : this.textWorker;
    if (!w) return { text: '', confidence: 0 };
    const r = await w.recognize(this.prepare(img, img.height < 40 ? 3 : 2));
    return { text: r.data.text.trim(), confidence: r.data.confidence };
  }

  /**
   * 한 프레임 분석. 무거운 문자 OCR(대상·맵·채팅·퀘스트·대화창)은 여러 번에 나누어 돌려 CPU 사용을 줄인다.
   * source: 실제 게임 화면이면 GAME_OCR, 테스트 이미지면 SAMPLE
   */
  async analyze(frame: RgbaImage, cfg: AppConfig, meta: { gameRunning: boolean; windowFound: boolean; windowTitle?: string; source: DataSource }, prev?: GameSnapshot): Promise<GameSnapshot> {
    const t = this.tick++;
    const at = Date.now();
    const fc: Partial<Record<RoiKey, number>> = {};
    const notes: string[] = [];
    const R = (k: RoiKey) => crop(frame, roiToPixels(cfg.roi[k], frame.width, frame.height));
    const snap: GameSnapshot = {
      at, gameRunning: meta.gameRunning, windowFound: meta.windowFound, windowTitle: meta.windowTitle, width: frame.width, height: frame.height,
      items: [], questLines: [], dead: false, disconnected: false, confidence: 0, fieldConfidence: fc, source: meta.source, notes,
    };
    // 1) 게이지 (빠름, 매 프레임)
    const hpG = measureGauge(R('hpBar'), cfg.gauges.hp);
    const dsG = measureGauge(R('dsBar'), cfg.gauges.ds);
    const expG = measureGauge(R('expBar'), cfg.gauges.exp);
    snap.hp = { ratio: hpG.ratio }; snap.ds = { ratio: dsG.ratio };
    fc.hpBar = hpG.confidence; fc.dsBar = dsG.confidence; fc.expBar = expG.confidence;
    const sat = meanSaturation(frame), bright = meanBrightness(frame);
    if (bright < 8) notes.push('화면이 거의 검은색 (로딩 또는 최소화)');

    if (this.ocrReady) {
      // 2) 숫자 OCR (매 프레임)
      const lv = await this.ocr(R('digimonLevel'), true);
      snap.digimonLevel = parseLevel(lv.text) ?? parseLevel('Lv' + lv.text);
      fc.digimonLevel = confidenceOf(lv.text, lv.confidence, snap.digimonLevel !== undefined);
      const ex = await this.ocr(R('expText'), true);
      const expPct = parseExpPercent(ex.text);
      fc.expText = confidenceOf(ex.text, ex.confidence, expPct !== undefined);
      snap.expPercent = expPct ?? (fc.expBar > 0.6 ? Math.round(expG.ratio * 10000) / 100 : undefined);
      const hpT = await this.ocr(R('hpText'), true);
      const hpF = parseFraction(hpT.text);
      fc.hpText = confidenceOf(hpT.text, hpT.confidence, !!hpF);
      if (hpF) snap.hp = hpF;
      // 3) 덜 자주 바뀌는 값은 돌아가며
      const slot = t % 4;
      if (slot === 0 || !prev) {
        const tl = await this.ocr(R('tamerLevel'), true);
        snap.tamerLevel = parseLevel(tl.text) ?? parseLevel('Lv' + tl.text);
        fc.tamerLevel = confidenceOf(tl.text, tl.confidence, snap.tamerLevel !== undefined);
        const dsT = await this.ocr(R('dsText'), true);
        const dsF = parseFraction(dsT.text); if (dsF) snap.ds = dsF;
        fc.dsText = confidenceOf(dsT.text, dsT.confidence, !!dsF);
        const po = await this.ocr(R('potion'), true);
        snap.potions = parsePotionCount(po.text); fc.potion = confidenceOf(po.text, po.confidence, snap.potions !== undefined);
      } else { snap.tamerLevel = prev?.tamerLevel; snap.potions = prev?.potions; snap.ds = dsG.confidence > 0.6 ? snap.ds : prev?.ds ?? snap.ds; }
      if (slot === 1 || !prev) {
        const tg = await this.ocr(R('target'), false);
        snap.target = parseTarget(tg.text); fc.target = confidenceOf(tg.text, tg.confidence, !!snap.target);
        const mp = await this.ocr(R('mapName'), false);
        const map = mp.text.replace(/[^\p{L}\p{N}\s\-]/gu, '').trim();
        snap.mapName = map.length >= 2 ? map : prev?.mapName; fc.mapName = confidenceOf(mp.text, mp.confidence, map.length >= 2);
      } else { snap.target = prev?.target; snap.mapName = prev?.mapName; }
      if (slot === 2 || !prev) {
        const chat = await this.ocr(R('chatLog'), false);
        this.lastChatText = chat.text;
        if (process.env.DIGIMON_DEBUG_OCR) console.log('[ocr chat]', JSON.stringify(chat));
        fc.chatLog = confidenceOf(chat.text, chat.confidence, true);
        // 같은 줄이 다음 분석에서 또 보이므로 새 줄만 처리 (중복 기록 방지)
        const fresh = chat.text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !this.lastSeenLines.has(l));
        for (const l of chat.text.split(/\r?\n/)) this.lastSeenLines.add(l.trim());
        if (this.lastSeenLines.size > 500) this.lastSeenLines = new Set([...this.lastSeenLines].slice(-200));
        snap.items = parseItemLines(fresh.join('\n'));
        if (detectDeath(fresh.join('\n'))) snap.dead = true;
      }
      if (slot === 3 || !prev) {
        const q = await this.ocr(R('quest'), false);
        snap.questLines = parseQuestLines(q.text).map((x) => `${x.name}${x.max ? ` (${x.cur}/${x.max})` : ''}${x.done ? ' 완료' : ''}`);
        fc.quest = confidenceOf(q.text, q.confidence, snap.questLines.length > 0);
        const dlg = await this.ocr(R('dialog'), false);
        if (detectDisconnect(dlg.text)) snap.disconnected = true;
        if (detectDeath(dlg.text)) snap.dead = true;
        snap.dungeonText = /던전|dungeon|남은\s*시간|클리어/i.test(dlg.text) ? dlg.text.slice(0, 200) : undefined;
      } else { snap.questLines = prev?.questLines ?? []; }
    } else {
      notes.push('OCR이 준비되지 않아 게이지 색상 분석만 사용합니다');
      if (fc.expBar > 0.6) snap.expPercent = Math.round(expG.ratio * 10000) / 100;
    }
    // 4) 미니맵 적 표시(빨간 점), 스킬 칸
    snap.minimapEnemyDots = countDots(R('minimap'), { r: 230, g: 30, b: 30, tolerance: 80 });
    snap.skillsReady = skillSlotsReady(R('skillBar'), 8);
    // 사망 시 화면이 흑백으로 바뀌는 경우: 채도가 매우 낮고 HP 0, 단 하얀 로딩 화면이나 UI를 못 읽은 화면은 제외
    if (sat < 0.04 && bright > 20 && bright < 200 && hpG.ratio === 0 && fc.hpBar! > 0.5 && (fc.digimonLevel ?? 0) > 0.3) { snap.dead = true; notes.push('흑백 화면 + HP 0 → 사망 추정'); }

    // 5) 전체 신뢰도: 핵심 항목(레벨·경험치·HP) 중심
    const core = [fc.digimonLevel ?? 0, Math.max(fc.expText ?? 0, (fc.expBar ?? 0) * 0.8), Math.max(fc.hpText ?? 0, (fc.hpBar ?? 0) * 0.8)];
    snap.confidence = Math.round((core.reduce((a, b) => a + b, 0) / core.length) * 100) / 100;
    // 직전 값과 비교해 말이 안 되는 변화가 있으면 신뢰도 낮춤 (예: 레벨이 줄어듦)
    if (prev?.digimonLevel && snap.digimonLevel && (snap.digimonLevel < prev.digimonLevel || snap.digimonLevel > prev.digimonLevel + 2)) {
      notes.push(`레벨 값 이상 (${prev.digimonLevel}→${snap.digimonLevel}), 직전 값 유지`);
      snap.digimonLevel = prev.digimonLevel; snap.confidence *= 0.6;
    }
    if (!snap.digimonLevel && prev?.digimonLevel) snap.digimonLevel = prev.digimonLevel;
    return snap;
  }
}
