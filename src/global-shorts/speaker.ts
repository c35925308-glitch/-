// 누가 말하는지 판단: 대사 시간 동안 각 인물의 입 움직임을 그 인물의 평소(말하지 않을 때) 움직임과 비교
import type { AudioStat, SpeakerAssignment, Track, Utterance } from './types';
import { meanDb } from './media';

/**
 * 기준값은 실제 영상(Seamless Interaction 3개, 대사 172문장)에서 정답과 비교해 정했다:
 * 화면 속 화자의 대사는 입 움직임이 평소의 평균 3.3배, 화면 밖 상대방 대사는 1.4배이고 소리가 약 6dB 작았다.
 * 입 움직임 1.8배 이상 + 그 사람이 확실히 말할 때보다 4dB 이상 작지 않을 때만 화자로 본다.
 */
export interface SpeakerOptions { minRatio?: number; minMargin?: number; minVisible?: number; audio?: AudioStat; maxDbDrop?: number }

function median(a: number[]): number {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

/** 인물별 기준값: 아무도 말하지 않는 시간의 입 움직임 중앙값 */
export function lipBaselines(tracks: Track[], utterances: Utterance[]): Map<number, number> {
  const speaking = (t: number) => utterances.some((u) => t >= u.start - 0.2 && t <= u.end + 0.2);
  const out = new Map<number, number>();
  for (const tr of tracks) {
    const quiet = tr.points.filter((p) => Number.isFinite(p.lip) && !speaking(p.t)).map((p) => p.lip);
    const all = tr.points.filter((p) => Number.isFinite(p.lip)).map((p) => p.lip);
    // 조용한 시간이 충분하지 않으면 전체의 하위 40% 값 (말하는 시간이 섞여 있어 중앙값은 높게 나옴)
    const base = quiet.length >= 15 ? median(quiet) : all.length ? [...all].sort((a, b) => a - b)[Math.floor(all.length * 0.4)] : NaN;
    out.set(tr.id, base);
  }
  return out;
}

export function assignSpeakers(utterances: Utterance[], tracks: Track[], opts: SpeakerOptions = {}): void {
  const minRatio = opts.minRatio ?? 1.8; const maxDbDrop = opts.maxDbDrop ?? 4; const minMargin = opts.minMargin ?? 1.3; const minVisible = opts.minVisible ?? 0.6;
  const base = lipBaselines(tracks, utterances);
  const ratioOf = new Map<string, Array<{ id: number; ratio: number; visible: number }>>();
  for (const u of utterances) {
    const dur = Math.max(0.1, u.end - u.start);
    const cands: Array<{ id: number; ratio: number; visible: number }> = [];
    for (const tr of tracks) {
      const pts = tr.points.filter((p) => p.t >= u.start && p.t <= u.end);
      if (!pts.length) continue;
      const span = pts.length >= 2 ? pts[pts.length - 1].t - pts[0].t + 0.1 : 0.1;
      const visible = Math.min(1, span / dur);
      if (visible < minVisible) continue;
      const lips = pts.map((p) => p.lip).filter(Number.isFinite);
      if (lips.length < 3) continue;
      const b = base.get(tr.id) ?? NaN;
      // 평균 대신 상위 60% 지점: 말하는 동안에도 쉬는 순간이 있음
      const s = [...lips].sort((x, y) => x - y);
      const level = s[Math.floor(s.length * 0.6)];
      const ratio = Number.isFinite(b) && b > 0 ? level / b : 0;
      cands.push({ id: tr.id, ratio, visible });
    }
    cands.sort((a, b) => b.ratio - a.ratio);
    ratioOf.set(u.id, cands);
  }
  // 사람마다 '확실히 말할 때'의 목소리 크기 (화면 밖 상대방 목소리는 마이크에서 멀어 작게 들림)
  const level = new Map<number, number>();
  if (opts.audio && opts.audio.db.length) {
    const by = new Map<number, number[]>();
    for (const u of utterances) { const c = ratioOf.get(u.id)!; if (c[0] && c[0].ratio >= 2.5 && (c.length === 1 || c[0].ratio / Math.max(1e-6, c[1].ratio) >= 1.5)) { const arr = by.get(c[0].id) ?? []; arr.push(meanDb(opts.audio, u.start, u.end)); by.set(c[0].id, arr); } }
    for (const [id, arr] of by) if (arr.length >= 3) level.set(id, median(arr));
  }
  // 사람마다 '확실히 말할 때'의 입 움직임 정도: 듣는 사람이 웃거나 반응할 때(평소의 약 3배)와 실제로 말할 때(약 10배)를 구분한다 (실측)
  const speakLevel = new Map<number, number>();
  {
    const by = new Map<number, number[]>();
    for (const u of utterances) { const c = ratioOf.get(u.id)!; if (c[0] && c[0].ratio >= 2.5 && (c.length === 1 || c[0].ratio / Math.max(1e-6, c[1].ratio) >= 1.5)) { const arr = by.get(c[0].id) ?? []; arr.push(c[0].ratio); by.set(c[0].id, arr); } }
    for (const [id, arr] of by) if (arr.length >= 3) speakLevel.set(id, median(arr));
  }
  const typical = (id: number, ratio: number) => { const l = speakLevel.get(id); return l === undefined || ratio >= l * 0.5; };
  const loudEnough = (id: number, u: Utterance) => { const l = level.get(id); return l === undefined || !opts.audio ? true : meanDb(opts.audio, u.start, u.end) >= l - maxDbDrop; };
  for (const u of utterances) {
    const cands = ratioOf.get(u.id)!;
    let a: SpeakerAssignment;
    if (!cands.length) a = { trackId: null, confidence: 0, method: 'none', reason: '말하는 동안 화면에 얼굴이 없음 (화면 밖 화자)' };
    else if (cands.length === 1) {
      const c = cands[0];
      a = c.ratio >= minRatio && loudEnough(c.id, u) && typical(c.id, c.ratio)
        ? { trackId: c.id, confidence: Math.min(1, 0.5 + (c.ratio - 1) * 0.6), method: 'single', reason: `화면의 유일한 인물, 입 움직임 평소의 ${c.ratio.toFixed(2)}배` }
        : { trackId: null, confidence: 0.2, method: 'none', reason: c.ratio >= minRatio ? '목소리가 이 인물보다 작음 — 화면 밖 화자일 가능성' : `입 움직임이 평소와 비슷함 (${c.ratio.toFixed(2)}배) — 화면 밖 화자일 수 있음` };
    } else {
      const [b1, b2] = cands;
      const margin = b1.ratio / Math.max(1e-6, b2.ratio);
      a = b1.ratio >= minRatio && margin >= minMargin && loudEnough(b1.id, u) && typical(b1.id, b1.ratio)
        ? { trackId: b1.id, confidence: Math.min(1, 0.4 + (margin - 1) * 0.5), method: 'lip', reason: `입 움직임 ${b1.ratio.toFixed(2)}배, 다음 인물보다 ${margin.toFixed(2)}배` }
        : { trackId: null, confidence: 0.2, method: 'none', reason: `여러 인물 중 화자를 확실히 구분하지 못함 (${b1.ratio.toFixed(2)} / ${b2.ratio.toFixed(2)})` };
    }
    u.speaker = a;
  }
  // 같은 사람이 이어서 말하는 짧은 문장: 앞뒤가 같은 화자로 확실하면 가운데도 그 사람 (입이 잠깐 가려진 경우)
  for (let i = 1; i < utterances.length - 1; i++) {
    const p = utterances[i - 1]; const c = utterances[i]; const n = utterances[i + 1];
    if (c.speaker?.trackId == null && p.speaker?.trackId != null && p.speaker.trackId === n.speaker?.trackId && c.start - p.end < 0.6 && n.start - c.end < 0.6 && c.end - c.start < 2.5) {
      const tr = tracks.find((x) => x.id === p.speaker!.trackId);
      const visible = tr?.points.some((pt) => pt.t >= c.start && pt.t <= c.end);
      if (visible && loudEnough(p.speaker.trackId, c)) c.speaker = { trackId: p.speaker.trackId, confidence: 0.55, method: 'lip', reason: '앞뒤 문장과 같은 화자 (짧은 문장, 쉼 없음)' };
    }
  }
}

/**
 * 한 문장 안에서 화자가 바뀌면(빠른 대화) 나눈다: 단어마다 입을 가장 많이 움직이는 인물을 보고,
 * 다른 인물로 바뀐 상태가 0.6초 이상 이어지면 그 사이에서 가장 길게 쉰 곳을 경계로 한다.
 */
export function splitBySpeaker(utterances: Utterance[], tracks: Track[]): Utterance[] {
  if (tracks.length < 2) return utterances;
  const base = lipBaselines(tracks, utterances);
  const out: Utterance[] = [];
  for (const u of utterances) {
    const labels = u.words.map((w) => {
      let best: number | null = null; let b1 = 0; let b2 = 0;
      for (const tr of tracks) {
        const lips = tr.points.filter((p) => p.t >= w.start - 0.15 && p.t <= w.end + 0.15 && Number.isFinite(p.lip)).map((p) => p.lip);
        if (!lips.length) continue;
        const r = lips.reduce((a, x) => a + x, 0) / lips.length / (base.get(tr.id) || 1);
        if (r > b1) { b2 = b1; b1 = r; best = tr.id; } else if (r > b2) b2 = r;
      }
      return b1 >= 2.0 && b1 >= b2 * 1.5 ? best : null;
    });
    // 세 단어 다수결로 떨림 제거
    const sm = labels.map((l, i) => { const win = labels.slice(Math.max(0, i - 1), i + 2).filter((x) => x != null); if (!win.length) return null; const c = new Map<number, number>(); for (const x of win) c.set(x!, (c.get(x!) ?? 0) + 1); return [...c.entries()].sort((a, b) => b[1] - a[1])[0][0]; });
    const cuts: number[] = [];
    let cur: number | null = null; let curStart = 0;
    for (let i = 0; i < sm.length; i++) {
      const l = sm[i]; if (l == null) continue;
      if (cur == null) { cur = l; curStart = i; continue; }
      if (l !== cur) {
        let j = i; while (j < sm.length && (sm[j] === l || sm[j] == null)) j++;
        // 새 화자 구간과 앞 구간이 모두 1초·3단어 이상일 때만 (조각 문장을 만들지 않는다)
        if (u.words[j - 1].end - u.words[i].start >= 1.0 && j - i >= 3 && i - (cuts[cuts.length - 1] ?? 0) >= 3 && u.words[i - 1].end - u.words[cuts[cuts.length - 1] ?? 0].start >= 1.0) {
          // 바뀐 지점 근처에서 가장 길게 쉰 단어 사이
          let k = i; let gapBest = -1;
          // 쉼 길이가 비슷하면(0.05초 이내) 실제로 바뀐 단어 쪽을 고른다
          for (let q = i; q >= Math.max(curStart + 1, i - 2); q--) { const g = u.words[q].start - u.words[q - 1].end; if (g > gapBest + 0.05) { gapBest = g; k = q; } }
          if (!cuts.length || k > cuts[cuts.length - 1]) cuts.push(k);
          cur = l; curStart = i;
        }
      }
    }
    if (!cuts.length) { out.push(u); continue; }
    const bounds = [0, ...cuts, u.words.length];
    for (let b = 0; b < bounds.length - 1; b++) {
      const ws = u.words.slice(bounds[b], bounds[b + 1]);
      if (!ws.length) continue;
      out.push({ ...u, id: u.id + String.fromCharCode(97 + b), start: ws[0].start, end: ws[ws.length - 1].end, words: ws, text: ws.map((w) => w.text).join(' ').replace(/\s+([,.!?;:])/g, '$1'), cues: b === bounds.length - 2 ? u.cues : [] });
    }
  }
  return out;
}
