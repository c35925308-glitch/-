import { useEffect, useState } from 'react';
import { call, type ToolStatus } from './api';

interface SettingsData { hasApiKey: boolean; hasOauth: boolean; ytClientId?: string; tools?: { whisper?: string; whisperModel?: string; ffmpegDir?: string }; capcutPath?: string; projectsDir?: string; autoResume?: boolean }

export function SettingsView({ tools, reloadTools, say, install }: { tools: ToolStatus | null; reloadTools: (f?: boolean) => Promise<void>; say: (s: string, e?: boolean) => void; install: { label: string; progress: number } | null }) {
  const [s, setS] = useState<SettingsData | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const load = async () => { const d = await call<SettingsData>('settings:get'); setS(d); setClientId(d.ytClientId ?? ''); };
  useEffect(() => { void load(); }, []);
  const t = tools?.tools;
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); say(ok); await load(); await reloadTools(true); } catch (e) { say((e as Error).message, true); } };
  const pick = async (kind: 'file' | 'folder', key: string) => { const f = await call<string[]>('dialog:pick', kind); if (f[0]) await run(() => call('tools:setPaths', { [key]: f[0] }), '경로를 저장했습니다'); };

  return (
    <div className="panel-page settings">
      <h2>⚙ 설정·도구</h2>
      <section>
        <h3>필수 도구 상태 {tools && <small>v{tools.version}</small>}</h3>
        <button className="btn small" onClick={() => reloadTools(true)}>다시 검사</button>
        <ul className="tools">
          <li className={t ? 'ok' : 'bad'}>FFmpeg/FFprobe: {t ? t.ffmpeg : tools?.error || '찾는 중'} {!t && <button className="btn small" onClick={() => run(() => call('tools:install', 'ffmpeg'), 'FFmpeg 설치 완료')}>무료 자동 설치</button>}</li>
          <li className={t?.whisper ? 'ok' : 'bad'}>whisper.cpp (대사 인식): {t?.whisper ?? '없음'} {!t?.whisper && <button className="btn small" onClick={() => run(() => call('tools:install', 'whisper'), 'whisper.cpp 설치 완료')}>무료 자동 설치</button>}</li>
          <li className={t?.whisperModel ? 'ok' : 'bad'}>음성 인식 모델: {t?.whisperModel ?? '없음'} {!t?.whisperModel && <button className="btn small" onClick={() => run(() => call('tools:install', 'model'), '모델 받기 완료')}>모델 받기 (약 470MB)</button>}</li>
          <li className={t?.tts.ok ? 'ok' : 'bad'}>내레이션 음성: {t?.tts.detail ?? '-'}</li>
          <li className={tools?.ollama.ok ? 'ok' : 'mid'}>로컬 AI (Ollama, 선택): {tools?.ollama.detail ?? '-'}</li>
          <li className={tools?.capcut ? 'ok' : 'mid'}>CapCut (선택): {tools?.capcut ?? '찾지 못함'} <button className="btn small" onClick={() => pick('file', 'capcut')}>CapCut.exe 지정</button></li>
        </ul>
        {install && install.progress < 1 && <div className="install">{install.label}: {Math.round(install.progress * 100)}%</div>}
        <div className="row">
          <button className="btn small" onClick={() => pick('file', 'whisper')}>whisper-cli 위치 지정</button>
          <button className="btn small" onClick={() => pick('file', 'whisperModel')}>모델 파일 지정</button>
          <button className="btn small" onClick={() => pick('folder', 'ffmpegDir')}>FFmpeg 폴더 지정</button>
        </div>
        <p className="hint">모든 도구는 무료·오픈소스입니다. 유료 서비스는 쓰지 않으며 자동 결제도 없습니다.</p>
      </section>
      <section>
        <h3>프로젝트 저장 위치</h3>
        <p>{tools?.projectsDir}</p>
        <button className="btn small" onClick={() => pick('folder', 'projectsDir')}>바꾸기</button>
        <label className="check"><input type="checkbox" checked={s?.autoResume !== false} onChange={(e) => run(() => call('settings:set', 'autoResume', e.target.checked), '저장했습니다')} /> 프로그램을 다시 켜면 중단된 작업을 자동으로 이어서 하기</label>
      </section>
      <section>
        <h3>YouTube Data API (인기 드라마 발굴 · 무료 할당량)</h3>
        <p className="hint">Google Cloud 콘솔에서 무료 API 키를 만들어 넣으세요. 키는 이 컴퓨터에 암호화해서 저장합니다. {s?.hasApiKey ? '✔ 저장된 키 있음' : '저장된 키 없음'}</p>
        <div className="row"><input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="API 키" /><button className="btn small" disabled={!apiKey} onClick={() => run(async () => { await call('settings:set', 'ytApiKey', apiKey); setApiKey(''); }, 'API 키를 저장했습니다')}>저장</button></div>
      </section>
      <section>
        <h3>유튜브 업로드 (선택 · OAuth)</h3>
        <p className="hint">데스크톱 앱용 OAuth 클라이언트 ID/보안 비밀을 넣고 로그인하세요. 업로드 기본 공개 설정은 <b>비공개</b>입니다. {s?.hasOauth ? '✔ 로그인됨' : '로그인 안 됨'}</p>
        <div className="row"><input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="클라이언트 ID" /><input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="클라이언트 보안 비밀" />
          <button className="btn small" onClick={() => run(async () => { await call('settings:set', 'ytClientId', clientId); if (secret) await call('settings:set', 'ytClientSecret', secret); setSecret(''); }, '저장했습니다')}>저장</button>
          <button className="btn small" onClick={() => run(() => call('youtube:login'), '유튜브 로그인 완료')}>유튜브 로그인</button></div>
      </section>
      <section>
        <h3>설정 백업·복원</h3>
        <div className="row">
          <button className="btn small" onClick={() => run(async () => { const r = await call<string | null>('settings:backup'); if (r) say('백업 저장: ' + r); }, '백업 완료')}>설정·프로젝트 목록 백업</button>
          <button className="btn small" onClick={() => run(async () => { const n = await call<number>('settings:restore'); say(`설정 ${n}개 복원`); }, '복원 완료')}>설정 복원</button>
        </div>
        <p className="hint">데이터 폴더: {tools?.dataDir}</p>
      </section>
    </div>
  );
}
