// Electron 자체 시험 결과 확인: 화면 버튼이 모두 있고, (영상을 줬다면) [전체 자동 제작]으로 쇼츠·일반 영상이 실제로 만들어졌는지
import { readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'smoke.json';
const r = JSON.parse(readFileSync(file, 'utf8'));
const NEED = ['인기 드라마 발굴', '영상 가져오기', '영상 분석', '후킹 제목 5개 생성', '30초 자동 제작', '60초 자동 제작', '90초 자동 제작', '내레이션 선택', '투명 말풍선 자막',
  '쇼츠 자동 제작', '일반 영상 자동 제작', '전체 자동 제작', '영상 미리보기', 'CapCut 가져오기', 'MP4 다운로드', '전체 파일 ZIP 저장', '제작 일시정지', '제작 취소', '실패 작업 다시 시작'];
let fail = 0;
const check = (ok, name, detail = '') => { console.log(`[${ok ? '통과' : '실패'}] ${name}${detail ? ': ' + detail : ''}`); if (!ok) fail++; };
check(r.ok === true, '프로그램 실행', r.error ?? r.uiTitle);
const buttons = (r.buttons ?? []).join(' | ');
for (const b of NEED) check(buttons.includes(b), `버튼 "${b}"`);
if (r.import) {
  check(r.clicked === true, '[전체 자동 제작] 버튼 클릭');
  check(Array.isArray(r.jobs) && r.jobs.every((j) => j.status === 'done'), '제작 작업 완료', JSON.stringify(r.jobs));
  const want = { 'shorts_9x16.mp4': [1080, 1920], 'youtube_16x9.mp4': [1920, 1080] };
  const dur = Number(process.env.STUDIO_SMOKE_DURATION ?? 30);
  for (const [f, [w, h]] of Object.entries(want)) {
    const p = r.ffprobe?.[f];
    if (!p || p === 'missing') { check(false, f, '파일 없음'); continue; }
    const v = p.probe.streams.find((s) => s.width), a = p.probe.streams.find((s) => s.codec_name === 'aac');
    const d = Number(p.probe.format.duration);
    check(v?.width === w && v?.height === h, `${f} 해상도`, `${v?.width}x${v?.height}`);
    check(v?.codec_name === 'h264' && !!a, `${f} H.264 + AAC`);
    check(Math.abs(d - dur) <= Math.max(1.5, dur * 0.05), `${f} 길이`, `${d.toFixed(2)}초 / 목표 ${dur}초`);
  }
} else console.log('(시험 영상 없이 실행: 화면과 버튼만 확인)');
console.log(fail ? `실패 ${fail}개` : '자체 시험 통과');
process.exit(fail ? 1 : 0);
