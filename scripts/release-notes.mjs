// 배포 설명 만들기: CHANGELOG_KR.md의 이 버전 부분 + 파일 검증값(SHA-256) + SmartScreen 안내 + 확인하지 못한 것
// 사용법: node scripts/release-notes.mjs --version 15.1.0 --dir release --out release-notes.md
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
const ROOT = resolve(import.meta.dirname, '..');
const version = String(args.version ?? JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version).replace(/^v/, '');
const dir = resolve(args.dir ?? 'release');

export function changelogSection(text, ver) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^## ${ver.replace(/\./g, '\\.')}(\\s|$)`).test(l));
  if (start < 0) throw new Error(`CHANGELOG_KR.md에 "## ${ver}" 부분이 없습니다`);
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}

export function shaTable(d) {
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith('.sha256')).sort().map((f) => {
    const [hash, name] = readFileSync(join(d, f), 'utf8').trim().split(/\s+/);
    if (!/^[0-9A-Fa-f]{64}$/.test(hash)) throw new Error(`${f}: 검증값 형식이 아닙니다`);
    return { name: name ?? f.replace(/\.sha256$/, ''), hash: hash.toUpperCase() };
  });
}

export function releaseNotes(ver, changelog, shas) {
  const body = changelogSection(changelog, ver).replace(/\s*\(아래 “Windows 보호 경고” 참고\)/, ' (아래 참고)');
  return [
    `# ASTRA JARVIS AI ${ver}`,
    '',
    '## 받을 파일',
    '- `ASTRA_JARVIS_offline_win_x64.zip`: **인터넷 없이 설치하는 꾸러미** (음성 인식 엔진·모델 포함). 압축을 풀고 `INSTALL_WINDOWS.bat` 실행, 안내는 꾸러미 안 `OFFLINE_README_KR.txt`. 대화 AI(Ollama)는 따로 설치합니다.',
    '- `ASTRA_JARVIS_win_x64.zip`: 이미 설치한 PC의 업데이트용 (제어판 "업데이트"·`UPDATE_JARVIS.bat`이 사용)',
    '- `ASTRA_JARVIS.exe`: 실행 파일 하나',
    '- 처음 설치는 저장소를 받아 `INSTALL_WINDOWS.bat`을 실행해도 됩니다 (필요한 것을 인터넷에서 받음).',
    '',
    '## 파일 검증값 (SHA-256)',
    shas.length ? '| 파일 | SHA-256 |\n|---|---|\n' + shas.map((s) => `| \`${s.name}\` | \`${s.hash}\` |`).join('\n') : '(검증값 파일 없음)',
    '',
    'PowerShell에서 `Get-FileHash .\\파일이름 -Algorithm SHA256`으로 확인하세요. 값이 한 글자라도 다르면 실행하지 말고 다시 내려받으세요.',
    '',
    '## Windows 보호 경고 (SmartScreen)',
    '자비스는 무료 프로그램이라 유료 코드 서명을 하지 않았습니다. 그래서 처음 실행할 때 "Windows의 PC 보호" 창이 나옵니다.',
    '위 검증값이 같은지 확인한 뒤 **"추가 정보" → "실행"** 을 누르세요.',
    '',
    body,
    '',
  ].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const text = releaseNotes(version, readFileSync(join(ROOT, 'CHANGELOG_KR.md'), 'utf8'), shaTable(dir));
  if (args.out) writeFileSync(args.out, text);
  else process.stdout.write(text);
}
