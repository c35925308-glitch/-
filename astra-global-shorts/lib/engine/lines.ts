// 실제 대사 → 말풍선 한 줄 단위로 나누고 화자를 정한다
import type { Analysis, Line, SpeechSegment, Word } from './types.ts';
import { decideSpeaker, mouthBaselines, type SpeakerParams, DEFAULT_SPEAKER_PARAMS } from './speakers.ts';

const CJK = /[぀-ヿ㐀-鿿가-힯]/;

export function splitSegment(seg: SpeechSegment, maxSec = 4.2): Array<{ start: number; end: number; text: string }> {
  const cjk = CJK.test(seg.text);
  const maxChars = cjk ? 24 : 64;
  const minChars = cjk ? 8 : 22;
  const tooLong = seg.end - seg.start > maxSec || seg.text.length > maxChars;
  if (!tooLong || seg.words.length < 2) return [{ start: seg.start, end: seg.end, text: seg.text }];
  const out: Array<{ start: number; end: number; text: string }> = [];
  let cur: Word[] = [];
  const join = (ws: Word[]) => (cjk ? ws.map((w) => w.text).join('') : ws.map((w) => w.text.trim()).join(' ')).replace(/\s+([,.!?;:])/g, '$1').trim();
  const flush = () => { if (cur.length) { out.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: join(cur) }); cur = []; } };
  for (let i = 0; i < seg.words.length; i++) {
    const w = seg.words[i];
    const prev = cur[cur.length - 1];
    if (prev && w.start - prev.end > 0.6) flush();
    cur.push(w);
    const len = join(cur).length; const dur = cur[cur.length - 1].end - cur[0].start;
    const punct = /[.!?。！？,，、;]$/.test(w.text.trim());
    const remaining = seg.words.length - i - 1;
    if ((len >= maxChars || dur >= maxSec || (punct && len >= minChars)) && remaining >= 1) flush();
  }
  flush();
  // 너무 짧은 마지막 조각은 앞 줄에 붙인다
  if (out.length > 1 && out[out.length - 1].text.length < (cjk ? 4 : 10)) {
    const last = out.pop()!; const p = out[out.length - 1];
    p.text = cjk ? p.text + last.text : `${p.text} ${last.text}`; p.end = last.end;
  }
  return out.filter((o) => o.text.trim());
}

interface Part { seg: SpeechSegment; k: number; start: number; end: number; text: string }

/** 같은 장면·같은 얼굴들이 보이는 연속 대사를 하나의 "말 차례"로 묶는다 */
export function groupTurns(parts: Part[], a: Analysis): Part[][] {
  const visibleAt = (t: number) => a.tracks.filter((tr) => tr.start <= t + 0.2 && tr.end >= t - 0.2).map((tr) => tr.id).sort().join(',');
  const cutBetween = (x: number, y: number) => a.scenes.some((sc) => sc.start > x && sc.start <= y);
  const groups: Part[][] = [];
  let cur: Part[] = []; let curKey = '';
  for (const p of parts) {
    const key = visibleAt((p.start + p.end) / 2);
    const prev = cur[cur.length - 1];
    if (prev && (p.start - prev.end > 1.5 || key !== curKey || cutBetween(prev.end, p.start) || p.end - cur[0].start > 45)) { groups.push(cur); cur = []; }
    if (!cur.length) curKey = key;
    cur.push(p);
  }
  if (cur.length) groups.push(cur);
  return groups;
}

export function buildLines(sourceId: string, a: Analysis, params: SpeakerParams = DEFAULT_SPEAKER_PARAMS, bubbleMinConfidence = 0.45): Line[] {
  const base = mouthBaselines(a.tracks, a.segments);
  const parts: Part[] = a.segments.flatMap((seg) => splitSegment(seg).map((p, k) => ({ seg, k, ...p })));
  const lines: Line[] = [];
  const labelOf = new Map<number, string>();
  lastReasons.clear();
  for (const turn of groupTurns(parts, a)) {
    const spans: Array<[number, number]> = turn.map((p) => [p.start, p.end]);
    const d = decideSpeaker(spans, a.tracks, base, a.loudness, params, a.media.width);
    for (const p of turn) {
      // 말 차례 전체로 정한 화자라도, 이 줄 동안 그 얼굴이 화면에 충분히 보여야 말풍선을 단다
      let track = d.track; let conf = d.confidence; let reason = d.reason;
      if (track !== null) {
        const tr = a.tracks.find((x) => x.id === track)!;
        const n = tr.samples.filter((x) => x.t >= p.start && x.t <= p.end).length;
        const expected = Math.max(1, (p.end - p.start) * a.sampleFps * 0.5);
        if (n < expected) { track = null; conf = Math.min(conf, 0.3); reason = '이 줄에서는 화자 얼굴이 화면에 없음'; }
      }
      const bubble = track !== null && conf >= bubbleMinConfidence;
      if (bubble && !labelOf.has(track!)) labelOf.set(track!, `인물 ${labelOf.size + 1}`);
      const id = `${sourceId.slice(0, 8)}-${p.seg.id}-${p.k}`;
      lastReasons.set(id, bubble ? reason : `일반 자막: ${reason}`);
      lines.push({
        id, sourceId, segId: p.seg.id, start: p.start, end: p.end, text: p.text, ko: '', translation: 'none',
        speakerTrack: bubble ? track : null, speakerLabel: bubble ? labelOf.get(track!)! : '화자 불확실', speakerConfidence: conf,
        display: bubble ? 'bubble' : 'subtitle', dx: 0, dy: 0, opacity: null, tail: 'auto', position: 'auto', edited: false,
      });
    }
  }
  return lines;
}

const lastReasons = new Map<string, string>();
/** 마지막 buildLines 의 말풍선/자막 판단 이유 (편집 화면 표시용) */
export function speakerReasons(): Record<string, string> { return Object.fromEntries(lastReasons); }
