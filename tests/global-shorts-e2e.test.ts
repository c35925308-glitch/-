// 실제 영상 E2E: whisper.cpp + 얼굴 모델 + (있으면) Ollama로 끝까지 제작하고, 정답(누가 언제 무엇을 말했는지)과 비교한다.
// 준비물 (없으면 건너뜀):
//   SHORTS_E2E_DIALOGUE=<폴더>  scripts/global-shorts-dialogue-fixture.mjs로 만든 폴더 (dialogue_fixture.mp4 + truth.json)
//   WHISPER_CLI_BIN, SHORTS_WHISPER_MODEL(또는 WHISPER_MODEL), SHORTS_FACE_MODEL  (또는 SHORTS_HOME 아래 tools/, models/)
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveTools } from '../src/global-shorts/tools';
import { makeShorts } from '../src/global-shorts/pipeline';

const dir = process.env.SHORTS_E2E_DIALOGUE ?? '';
const t = resolveTools();
const ready = !!dir && existsSync(join(dir, 'truth.json')) && !!t.whisperCli && !!t.whisperModel && !!t.faceModel;

interface Turn { start: number; end: number; speaker: 'left' | 'right'; text: string }

describe.skipIf(!ready)('E2E: 2인 대화 영상 → 쇼츠 (실제 인식·검출·렌더링)', () => {
  it('실제 대사만, 맞는 화자 방향으로, 얼굴을 가리지 않고, 타이밍에 맞게', async () => {
    const truth = JSON.parse(readFileSync(join(dir, 'truth.json'), 'utf8')) as { video: string; turns: Turn[] };
    const out = mkdtempSync(join(tmpdir(), 'shorts-e2e-'));
    // 정답과 1:1로 비교하려고 전체 길이를 쓴다 (대사 순서 유지)
    const r = await makeShorts({ inputs: [truth.video], outDir: out, settings: { length: 90, speed: 1 }, keepWork: false });
    const src = r.sources[0];

    // 1) 인식한 대사는 모두 실제 대사(정답)와 겹친다 — 없는 대사를 만들지 않음
    // 정답 대사는 축약형을 풀어 쓰고 군말을 뺀 정리본이라 같은 형태로 맞춰 비교한다 (예: "how'd" ↔ "how did", "cuz" ↔ "because")
    const FILLER = new Set(['like', 'yeah', 'um', 'uh', 'oh', 'so', 'well']);
    const norm = (x: string) => x.toLowerCase().replace(/\bcuz\b/g, 'because').replace(/'d\b/g, ' did').replace(/n't\b/g, ' not').replace(/'re\b/g, ' are').replace(/'s\b/g, ' is')
      .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !FILLER.has(w));
    for (const u of src.utterances) {
      const turns = truth.turns.filter((x) => u.start < x.end + 0.5 && u.end > x.start - 0.5);
      expect(turns.length, `정답에 없는 대사: ${u.text}`).toBeGreaterThan(0);
      // 인식한 단어가 실제로 그 시간에 한 말에 들어 있는 비율 (지어낸 단어가 없는지)
      const bag = new Set(turns.flatMap((x) => norm(x.text)));
      const ws = norm(u.text);
      const precision = ws.filter((x) => bag.has(x)).length / Math.max(1, ws.length);
      expect(precision, u.text).toBeGreaterThanOrEqual(0.6);
    }
    // 정답 대사의 대부분을 인식
    const found = truth.turns.filter((x) => src.utterances.some((u) => u.start < x.end && u.end > x.start)).length;
    expect(found / truth.turns.length).toBeGreaterThanOrEqual(0.8);

    // 2) 화자 판단: 말풍선을 붙인 대사는 정답 쪽(왼쪽/오른쪽) 사람이어야 함. 틀린 말풍선은 없어야 하고, 확실하지 않으면 일반 자막
    const W = src.probe.width;
    let right = 0; let wrong = 0;
    const mixed: string[] = [];
    for (const u of src.utterances) {
      if (u.speaker?.trackId == null) continue;
      const tr = src.tracks.find((x) => x.id === u.speaker!.trackId)!;
      const pts = tr.points.filter((p) => p.t >= u.start && p.t <= u.end);
      const cx = pts.reduce((a, p) => a + p.box.x + p.box.w / 2, 0) / pts.length;
      const side = cx < W / 2 ? 'left' : 'right';
      // 대사와 가장 많이 겹치는 정답 차례
      const turn = [...truth.turns].sort((a, b) => (Math.min(b.end, u.end) - Math.max(b.start, u.start)) - (Math.min(a.end, u.end) - Math.max(a.start, u.start)))[0];
      if (side === turn.speaker) right++; else { wrong++; mixed.push(`${u.start.toFixed(1)} ${u.text} → ${side}, 정답 ${turn.speaker}`); }
    }
    console.log(`화자 판단: 맞음 ${right}, 틀림 ${wrong}, 판단 보류 ${src.utterances.length - right - wrong}`);
    expect(wrong, mixed.join('\n')).toBe(0);
    // 틀린 말풍선은 0개여야 하고(가장 중요), 입 움직임이 아주 작은 사람의 대사는 일반 자막으로 대신해도 된다
    expect(right).toBeGreaterThanOrEqual(Math.ceil(src.utterances.length / 3));

    // 3) 완성 영상 검수 결과
    const c = r.qa.checks;
    expect(c.resolution).toBe('1080x1920');
    expect(Number(c.fps)).toBeCloseTo(30, 1);
    expect(c.videoCodec).toBe('h264'); expect(c.audioCodec).toBe('aac');
    expect(Number(c.audioTextMatchRate)).toBeGreaterThanOrEqual(0.8);
    expect(Number(c.maxFaceOverlap)).toBeLessThanOrEqual(0.08);
    // whisper 단어 시각 자체의 흔들림(±0.5초)을 감안한 기준
    if (c.meanAbsTimingOffset !== undefined) expect(Number(c.meanAbsTimingOffset)).toBeLessThan(0.5);
    if (c.speakerPositionOkRate !== undefined) expect(Number(c.speakerPositionOkRate)).toBeGreaterThanOrEqual(0.9);
    expect(r.qa.issues.filter((i) => i.level === 'error' && !i.fixed)).toEqual([]);

    // 4) 말풍선 꼬리는 화자의 입 쪽을 향한다
    for (const cue of r.cues.filter((x) => x.kind === 'bubble')) for (const f of cue.frames) {
      expect(f.tail).toBeTruthy();
      const base = f.tail!.side === 'bottom' ? { x: f.tail!.at, y: f.box.y + f.box.h } : f.tail!.side === 'top' ? { x: f.tail!.at, y: f.box.y } : f.tail!.side === 'left' ? { x: f.box.x, y: f.tail!.at } : { x: f.box.x + f.box.w, y: f.tail!.at };
      const toTip = { x: f.tail!.tip.x - base.x, y: f.tail!.tip.y - base.y }; const toMouth = { x: f.mouth!.x - base.x, y: f.mouth!.y - base.y };
      const cos = (toTip.x * toMouth.x + toTip.y * toMouth.y) / (Math.hypot(toTip.x, toTip.y) * Math.hypot(toMouth.x, toMouth.y));
      expect(cos).toBeGreaterThan(0.95);
    }

    // 5) 업로드 자료 개수
    const y = r.youtube;
    expect(y.titles.length).toBe(5); expect(y.hookTitles.length).toBe(5); expect(y.recommendedTitle).toBeTruthy();
    expect(y.hashtags.length).toBe(15); expect(y.tags.length).toBe(20); expect(y.pinnedComments.length).toBe(3); expect(y.thumbnails.length).toBe(3);
    for (const h of y.hashtags) expect(h.startsWith('#')).toBe(true);
    expect(existsSync(join(out, 'shorts_final.mp4'))).toBe(true);
  }, 1800000);
});
