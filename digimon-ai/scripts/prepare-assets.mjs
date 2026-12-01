// 오프라인 OCR 언어 데이터(한국어·영어)와 자료 입력 양식을 data 폴더에 준비
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const require = createRequire(import.meta.url);
mkdirSync('data/tessdata', { recursive: true });
for (const lang of ['kor', 'eng']) {
  const pkg = dirname(require.resolve(`@tesseract.js-data/${lang}/package.json`));
  const src = join(pkg, '4.0.0_best_int', `${lang}.traineddata.gz`);
  if (!existsSync(src)) throw new Error('OCR 언어 데이터가 없습니다: ' + src);
  copyFileSync(src, join('data/tessdata', `${lang}.traineddata.gz`));
  console.log('OCR 언어 데이터:', lang);
}
const template = {
  "설명": "실제 게임에서 확인한 자료만 입력하세요. 가져오면 같은 종류의 예시(SAMPLE) 데이터는 지워지고 '사용자 확인 자료'로 표시됩니다. 이 설명 항목은 지워도 됩니다.",
  huntingGrounds: [
    { name: '사냥터 이름', area: '지역 이름', minLevel: 30, maxLevel: 40, note: '확인한 출처/날짜',
      monsters: [ { name: '몬스터 이름', level: 33, exp: 2500, hp: 18000, danger: 1, aggressive: false } ] },
  ],
  quests: [ { name: '퀘스트 이름', minLevel: 30, expReward: 50000, estMinutes: 15, daily: true } ],
  dungeons: [ { name: '던전 이름', minLevel: 40, recommendedPower: 15000, bossDanger: 3, expReward: 300000, estMinutes: 20, dailyLimit: 2 } ],
  expTable: [ { level: 30, requiredExp: 1000000 }, { level: 31, requiredExp: 1100000 } ],
};
writeFileSync('data/import_template.json', JSON.stringify(template, null, 2), 'utf8');
console.log('자료 입력 양식: data/import_template.json');
