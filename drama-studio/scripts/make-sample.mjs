// 시험용 원본 영상 만들기 (저작권 없는 자체 제작 영상)
// 직접 쓴 짧은 이야기 "마지막 증거"를 espeak-ng 한국어 음성 + 인물 화면으로 만든다.
// 인물 얼굴 이미지(--face)를 주면 얼굴이 좌우로 천천히 움직이는 화면을 만들어 얼굴 인식·말풍선 추적까지 시험할 수 있다.
// 사용: node scripts/make-sample.mjs [출력경로] [--face 얼굴이미지]   (ffmpeg, espeak-ng 필요)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const fi = args.indexOf('--face');
const face = fi >= 0 ? resolve(args[fi + 1]) : null;
const out = resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--face') ?? 'samples/sample_drama.mp4');
mkdirSync(dirname(out), { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'studio-sample-'));

// 인물: 목소리 높이·속도가 달라 화자 구분 시험이 된다
const VOICE = {
  강: { v: 'ko', p: 22, s: 150, side: 'L', tint: '1:0:0:0:0:1:0:0:0:0:1:0' },
  정: { v: 'ko', p: 48, s: 140, side: 'R', tint: '1.1:0:0:0:0:0.95:0:0:0:0:0.8:0' },
  윤: { v: 'ko+f3', p: 75, s: 160, side: 'R', tint: '0.85:0:0:0:0:0.95:0:0:0:0:1.15:0' },
};
const SCENES = [
  ['0x14202e', [['강', '이 사건, 처음부터 뭔가 이상했어요.'], ['정', '강 형사, 이제 그만 덮자. 위에서 끝내라고 했어.'], 2.5, ['강', '피해자 휴대폰이 사라졌습니다. 누군가 가져간 거예요.'], 2.0]],
  ['0x1a1a22', [3.0, ['정', '오늘은 일찍 들어가. 요즘 너무 무리했어.'], ['강', '네, 알겠습니다. 내일 다시 보고드리겠습니다.'], 3.0]],
  ['0x2a2018', [['윤', '그 휴대폰, 제가 찾았어요. 그런데 이상한 게 있어요.'], ['강', '뭐가 이상하다는 겁니까?'], 1.0, ['윤', '마지막 통화 상대가 반장님이에요.'], 2.0]],
  ['0x2e1414', [['강', '반장님, 그날 밤 피해자와 통화하셨습니까?'], ['정', '무슨 소리야. 나는 그 사람 몰라.'], ['강', '통화 기록이 남아 있습니다.'], ['정', '그만해! 너 지금 누구를 의심하는 거야!', true], 1.5]],
  ['0x161c16', [4.0, ['윤', '형사님, 커피 드세요. 밤새 한숨도 못 주무셨잖아요.'], ['강', '고마워요. 윤 경장도 좀 쉬어요.'], 3.0]],
  ['0x1e1428', [2.0, ['윤', '형사님, 이 증거를 올리면 형사님도 다칩니다.'], ['강', '알고 있어요. 그래도 진실은 밝혀야죠.'], 2.0]],
  ['0x202020', [['정', '강 형사, 너 나 믿었잖아. 십 년을 같이 일했어.'], ['강', '그래서 더 묻고 싶습니다. 왜 그러셨어요?'], 1.5, ['정', '나도 어쩔 수 없었다. 돈이 필요했어.'], 2.0, ['강', '그 돈 때문에 사람이 죽었습니다!', true], 1.5]],
  ['0x2a2216', [['강', '반장님, 지금부터 하시는 말씀은 모두 기록됩니다.'], ['윤', '끝났어요. 이제 정말 끝났어요.'], ['강', '아니요. 이제 시작입니다.'], 2.5]],
];

function sh(cmd, a) {
  const r = spawnSync(cmd, a, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} 실패: ${r.stderr?.slice(-800)}`);
  return r.stdout;
}

const shots = [];
const cues = [];
let clock = 0;
let n = 0;
for (const [bg, items] of SCENES) {
  for (const it of items) {
    const shot = join(tmp, `shot${String(n++).padStart(3, '0')}.mp4`);
    let speaker = null; let wav = null; let dur;
    if (typeof it === 'number') dur = it;
    else {
      const [who, text, loud] = it;
      speaker = who;
      wav = join(tmp, `line${n}.wav`);
      const v = VOICE[who];
      sh('espeak-ng', ['-v', v.v, '-p', String(v.p + (loud ? 12 : 0)), '-s', String(v.s + (loud ? 25 : 0)), '-a', loud ? '200' : '120', '-w', wav, text]);
      const speech = Number(sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav]).trim());
      dur = speech + 0.5;
      cues.push({ start: clock, end: clock + speech, text });
    }
    const close = n % 3 === 0 && speaker;
    const audioIn = wav ? ['-i', wav] : ['-f', 'lavfi', '-i', `anoisesrc=c=brown:a=0.02:d=${dur}`];
    let inputs, graph;
    if (face && existsSync(face)) {
      // 얼굴 이미지 인물: 말하는 사람은 크게·밝게, 좌우로 천천히 이동 (말풍선 추적 시험)
      const who = speaker ?? '강';
      const other = VOICE[who].side === 'L' ? '정' : '강';
      const fig = (w, size, x0, dx, lbl, k, dim) => `[${k}:v]scale=-2:${size},${VOICE[w].side === 'R' ? 'hflip,' : ''}colorchannelmixer=${VOICE[w].tint}${dim ? ',eq=brightness=-0.25' : ''},format=rgba[${lbl}]`;
      inputs = ['-loop', '1', '-t', String(dur), '-i', face, '-loop', '1', '-t', String(dur), '-i', face];
      if (close) {
        graph = `${fig(who, 900, 0, 0, 'p1', 2)};[0:v][p1]overlay=x='(W-w)/2+40*sin(t*0.8)':y=120:shortest=1,noise=alls=3:allf=t,vignette,format=yuv420p[v]`;
      } else {
        const lx = VOICE[who].side === 'L' ? who : other, rx = VOICE[who].side === 'L' ? other : who;
        graph = `${fig(lx, 640, 0, 0, 'pl', 2, lx !== who && !!speaker)};${fig(rx, 640, 0, 0, 'pr', 3, rx !== who && !!speaker)};`
          + `[0:v][pl]overlay=x='180+30*t':y=300:shortest=1[t1];[t1][pr]overlay=x='W-w-180-20*t':y=300:shortest=1,noise=alls=3:allf=t,vignette,format=yuv420p[v]`;
      }
      sh('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${bg}:s=1920x1080:r=30:d=${dur}`, ...audioIn, ...inputs,
        '-filter_complex', `${graph};[1:a]aresample=48000,apad,atrim=0:${dur},pan=stereo|c0=c0|c1=c0[a]`,
        '-map', '[v]', '-map', '[a]', '-t', String(dur), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '160k', shot]);
    } else {
      const box = (x, color, on) => `drawbox=x=${x - 75}:y=380:w=150:h=180:color=${on ? color : '0x303030'}:t=fill,drawbox=x=${x - 165}:y=580:w=330:h=500:color=${on ? color : '0x303030'}@0.9:t=fill`;
      const vf = `${box(560, '0x6f8fb0', !speaker || VOICE[speaker].side === 'L')},${box(1360, '0xa07850', !speaker || VOICE[speaker].side === 'R')},noise=alls=3:allf=t,vignette`;
      sh('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${bg}:s=1920x1080:r=30:d=${dur}`, ...audioIn,
        '-filter_complex', `[0:v]${vf},format=yuv420p[v];[1:a]aresample=48000,apad,atrim=0:${dur},pan=stereo|c0=c0|c1=c0[a]`,
        '-map', '[v]', '-map', '[a]', '-t', String(dur), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '160k', shot]);
    }
    shots.push(shot);
    clock += Number(sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', shot]).trim());
  }
}
const list = join(tmp, 'list.txt');
writeFileSync(list, shots.map((s) => `file '${s.replace(/\\/g, '/')}'`).join('\n'));
sh('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out]);
rmSync(tmp, { recursive: true, force: true });
// 대본 자막 (실제 대사 시각) — 음성 인식 없이 시험하거나 인식 정확도를 비교할 때 사용
const ts = (t) => {
  const ms = Math.round(t * 1000);
  const p = (v, k = 2) => String(v).padStart(k, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
writeFileSync(out.replace(/\.mp4$/i, '.srt'), cues.map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text}\n`).join('\n'));
console.log('시험용 원본 영상:', out, face ? '(얼굴 이미지 인물)' : '(도형 인물)');
