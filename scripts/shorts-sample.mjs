// 드라마 쇼츠 엔진 시험용 원본 영상 만들기 (저작권 없는 자체 제작 영상)
// 직접 쓴 짧은 이야기 "마지막 증거"를 도형 화면 + espeak-ng 한국어 음성으로 만든다.
// 사용: node scripts/shorts-sample.mjs [출력경로]   (ffmpeg, espeak-ng 필요)
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';

const out = resolve(process.argv[2] ?? 'deliverables/sample/sample_drama.mp4');
mkdirSync(dirname(out), { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'shorts-sample-'));

const VOICE = { 강: { p: 28, s: 150, side: 'L', color: '0x6f8fb0' }, 정: { p: 42, s: 145, side: 'R', color: '0xa07850' }, 윤: { p: 78, s: 160, side: 'R', color: '0xb07090' } };
// [장면 배경색, [화자, 대사, 큰소리?] | 숫자(초, 대사 없는 공백)]
const SCENES = [
  ['0x14202e', [['강', '이 사건, 처음부터 뭔가 이상했어요.'], ['정', '강 형사, 이제 그만 덮자. 위에서 끝내라고 했어.'], 2.0, ['강', '피해자 휴대폰이 사라졌습니다. 누군가 가져간 거예요.']]],
  ['0x2a2018', [['윤', '그 휴대폰, 제가 찾았어요. 그런데 이상한 게 있어요.'], ['강', '뭐가 이상하다는 겁니까?'], 1.0, ['윤', '마지막 통화 상대가 반장님이에요.'], 2.0]],
  ['0x2e1414', [['강', '반장님, 그날 밤 피해자와 통화하셨습니까?'], ['정', '무슨 소리야. 나는 그 사람 몰라.'], ['강', '통화 기록이 남아 있습니다.'], ['정', '그만해! 너 지금 누구를 의심하는 거야!', true]]],
  ['0x1e1428', [2.0, ['윤', '형사님, 이 증거를 올리면 형사님도 다칩니다.'], ['강', '알고 있어요. 그래도 진실은 밝혀야죠.'], 2.0]],
  ['0x202020', [['정', '강 형사, 너 나 믿었잖아. 십 년을 같이 일했어.'], ['강', '그래서 더 묻고 싶습니다. 왜 그러셨어요?'], 1.5, ['정', '나도 어쩔 수 없었다. 돈이 필요했어.'], 2.0]],
  ['0x2a2216', [['강', '반장님, 지금부터 하시는 말씀은 모두 기록됩니다.'], ['윤', '끝났어요. 이제 정말 끝났어요.'], ['강', '아니요. 이제 시작입니다.'], 2.0]],
];

function sh(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} 실패: ${r.stderr?.slice(-800)}`);
  return r.stdout;
}

const shots = [];
let n = 0;
for (const [bg, items] of SCENES) {
  for (const it of items) {
    const shot = join(tmp, `shot${String(n++).padStart(3, '0')}.mp4`);
    let speaker = null; let wav = null; let dur;
    if (typeof it === 'number') {
      dur = it;
    } else {
      const [who, text, loud] = it;
      speaker = who;
      wav = join(tmp, `line${n}.wav`);
      const v = VOICE[who];
      sh('espeak-ng', ['-v', 'ko', '-p', String(v.p + (loud ? 12 : 0)), '-s', String(v.s + (loud ? 25 : 0)), '-a', loud ? '200' : '120', '-w', wav, text]);
      dur = Number(sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav]).trim()) + 0.5;
    }
    // 화면: 배경 + 두 인물 실루엣(말하는 사람이 밝게) + 필름 그레인. 대사마다 구도를 바꿔 장면 전환이 생기게 한다
    const close = n % 3 === 0;
    const fig = (x, color, on) => {
      const s = close ? 1.6 : 1;
      const hw = Math.round(150 * s), bw = Math.round(330 * s);
      const hx = Math.round(x - hw / 2), bx = Math.round(x - bw / 2);
      const top = close ? 260 : 380;
      const c = on ? color : '0x303030';
      return `drawbox=x=${hx}:y=${top}:w=${hw}:h=${Math.round(180 * s)}:color=${c}:t=fill,drawbox=x=${bx}:y=${top + Math.round(200 * s)}:w=${bw}:h=1080:color=${c}@0.9:t=fill`;
    };
    const sideOf = (w) => VOICE[w].side;
    const left = speaker ? sideOf(speaker) === 'L' : false;
    const right = speaker ? sideOf(speaker) === 'R' : false;
    const rColor = speaker && right ? VOICE[speaker].color : VOICE['정'].color;
    const vf = close && speaker
      ? `${fig(960, VOICE[speaker].color, true)},noise=alls=12:allf=t,vignette`
      : `${fig(560, VOICE['강'].color, left || !speaker)},${fig(1360, rColor, right || !speaker)},noise=alls=12:allf=t,vignette`;
    const audioIn = wav
      ? ['-i', wav]
      : ['-f', 'lavfi', '-i', `anoisesrc=c=brown:a=0.02:d=${dur}`];
    sh('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${bg}:s=1920x1080:r=30:d=${dur}`, ...audioIn,
      '-filter_complex', `[0:v]${vf},format=yuv420p[v];[1:a]aresample=48000,apad,atrim=0:${dur},pan=stereo|c0=c0|c1=c0[a]`,
      '-map', '[v]', '-map', '[a]', '-t', String(dur), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', shot]);
    shots.push(shot);
  }
}
const list = join(tmp, 'list.txt');
writeFileSync(list, shots.map((s) => `file '${s}'`).join('\n'));
sh('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out]);
rmSync(tmp, { recursive: true, force: true });
console.log('시험용 원본 영상:', out);
