// 데스크톱 오버레이: 평소엔 오른쪽 아래 작은 로고, "자비스" 호출 시 화면 중앙 홀로그램
import { JarvisApi } from './engine/api';
import { JarvisEngine, STATE_LABEL } from './engine/conversation';
import { Hologram } from './ui/hologram';
import { mountLogo, LOGO_CSS } from './ui/logo-widget';
import type { AllSettings } from '../shared/settings';
import { GUIDE_TEXT } from '../shared/a11y';

const desk = window.jarvisDesktop;
const style = document.createElement('style');
style.textContent = LOGO_CSS;
document.head.appendChild(style);

const api = new JarvisApi();
const engine = new JarvisEngine(api);
engine.pcMic = true; // 제어판·시작 마법사에서 고른 PC 마이크를 씀
const $ = (id: string) => document.getElementById(id)!;
const sub = $('sub');
const stateEl = $('state');
const dot = $('dot');
const errEl = $('err');
let settings: AllSettings | null = null;
let mode: 'widget' | 'hologram' | 'fullscreen' = 'widget';
let errTimer = 0;

const logo = mountLogo($('widget'), engine.settings.theme);
// WebGL을 쓸 수 없는 PC(그래픽 드라이버 문제)에서는 SVG 로고로 대체
let holo: Pick<Hologram, 'appear' | 'disappear' | 'setTheme' | 'setVisibleImmediate'> & { state: string };
try {
  holo = new Hologram($('holo') as HTMLCanvasElement, { levels: () => engine.getLevels(), spectrum: () => engine.audio.spectrum() }, engine.settings.theme);
} catch (e) {
  console.warn('WebGL 사용 불가, SVG 홀로그램으로 대체', e);
  const big = document.createElement('div');
  big.className = 'jlogo';
  big.style.cssText = 'position:fixed;inset:12%;display:none';
  document.body.appendChild(big);
  const l2 = mountLogo(big, engine.settings.theme);
  setInterval(() => { const l = engine.getLevels(); l2.setLevel(Math.max(l.mic, l.out)); }, 50);
  holo = { state: '', appear: () => (big.style.display = 'block'), disappear: () => (big.style.display = 'none'), setTheme: (t: AllSettings["theme"]) => l2.setTheme(t), setVisibleImmediate: (v: boolean) => (big.style.display = v ? 'block' : 'none') } as any;
}
holo.setVisibleImmediate(false);

function setMode(m: typeof mode) {
  mode = m;
  document.body.className = 'mode-' + m;
  if (m === 'widget') holo.disappear(); else holo.appear();
}
desk?.on('overlay:mode', (m) => setMode(m));

function applySettings(s: AllSettings) {
  settings = s;
  engine.applySettings(s);
  holo.setTheme(s.theme);
  logo.setTheme(s.theme);
  document.documentElement.style.setProperty('--c', s.theme.highContrast ? '#ffd60a' : s.theme.color);
  // 아주 큰 글씨: 홀로그램 자막도 크게
  sub.style.fontSize = s.theme.largeText ? 'clamp(28px, 3.4vw, 48px)' : '';
  sub.style.color = s.theme.highContrast ? '#ffffff' : '';
  sub.style.background = s.theme.highContrast ? 'rgba(0,0,0,.85)' : '';
}

function showError(m: string) {
  errEl.textContent = m;
  errEl.style.display = mode === 'widget' ? 'none' : 'block';
  clearTimeout(errTimer);
  errTimer = window.setTimeout(() => (errEl.style.display = 'none'), 6000);
}

// 실제 레벨로 위젯 로고 반응
setInterval(() => { const l = engine.getLevels(); logo.setLevel(Math.max(l.mic, l.out)); }, 50);

engine.on('state', ({ state, label }) => {
  stateEl.textContent = label.toUpperCase();
  dot.className = state;
  holo.state = state;
  ws.send({ type: 'state', state });
  desk?.send('engine:state', { state, label });
});
engine.on('wake', () => {
  // 호출 → 로고 확대 → 홀로그램 등장
  desk?.send('overlay:request-mode', settings?.desktop.hologramMode === 'fullscreen' ? 'fullscreen' : 'hologram');
  sub.textContent = '';
});
engine.on('sleep', () => { sub.textContent = ''; desk?.send('overlay:request-mode', 'widget'); });
engine.on('transcript', (r) => { if (r.text) sub.innerHTML = `<span style="opacity:.75">나: ${escapeHtml(r.text)}</span>`; });
engine.on('waiting', (w) => { sub.innerHTML = `<span style="opacity:.75">나: ${escapeHtml(w.text || '…')}</span><br><small style="opacity:.6">계속 말씀하세요 · 최대 ${w.seconds}초 기다립니다</small>`; });
engine.on('speaking', (t) => { sub.textContent = t; });
engine.on('reminder', ({ reminder }) => { sub.textContent = '⏰ ' + reminder.label; });
engine.on('error', (m) => { showError(m); desk?.send('engine:error', m); });
engine.on('ui-command', (c) => {
  const map: Record<string, string> = { hologram_show: 'hologram-show', hologram_hide: 'hologram-hide', fullscreen: 'fullscreen', small: 'small' };
  desk?.send('ui:command', map[c] ?? c);
});
engine.on('mic', (on) => desk?.send('engine:mic', on));

function escapeHtml(s: string) { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!)); }

async function handleCommand(cmd: string, args: any = {}) {
  try {
    switch (cmd) {
      case 'wake': return await engine.wake();
      case 'start': return await engine.micOn();
      case 'standby': return engine.standby();
      case 'stop-speaking': return engine.interruptSpeech();
      case 'mic-on': return await engine.micOn();
      case 'mic-off': return engine.micOff();
      case 'mic-toggle': return engine.audio.micOn ? engine.micOff() : await engine.micOn();
      case 'emergency-stop': return engine.emergencyStop();
      case 'resume': return await engine.resumeAfterSleep();
      case 'ask': return await engine.ask(String(args.text ?? ''));
      case 'speak': return await engine.speak(String(args.text ?? ''), args.preview);
    }
  } catch (e: any) { showError(e.message); }
}

const ws = api.connect((m) => {
  if (m.type === 'hello' || m.type === 'settings' || m.type === 'sync') { const s = { ...m.settings, _profile: m.profile }; applySettings(s); }
  if (m.type === 'profile' && settings) applySettings({ ...settings, _profile: m.profile } as any);
  if (m.type === 'command') handleCommand(m.cmd, m.args);
  if (m.type === 'emergency-stop') engine.emergencyStop();
  if (m.type === 'notice') { if (m.level === 'warn') showError(m.message); else sub.textContent = m.message; }
  if (m.type === 'reminder') engine.announce(m.reminder, m.missed);
}, (connected) => desk?.send('engine:server', connected));
desk?.on('engine:command', ({ cmd, args }) => handleCommand(cmd, args));

// 위젯: 클릭 = 제어판, 더블클릭 = 대화 시작, 드래그 = 이동
let drag: { x: number; y: number; moved: boolean } | null = null;
let clickTimer = 0;
const w = $('widget');
w.addEventListener('pointerdown', (e) => { drag = { x: e.screenX, y: e.screenY, moved: false }; w.setPointerCapture(e.pointerId); });
w.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.screenX - drag.x, dy = e.screenY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) { drag.moved = true; desk?.send('overlay:move', { dx, dy }); drag.x = e.screenX; drag.y = e.screenY; }
});
w.addEventListener('pointerup', () => {
  if (drag?.moved) desk?.send('overlay:move-end');
  else {
    clearTimeout(clickTimer);
    clickTimer = window.setTimeout(() => desk?.send('panel:open'), 260);
  }
  drag = null;
});
w.addEventListener('dblclick', () => { clearTimeout(clickTimer); engine.wake(); });
w.addEventListener('contextmenu', (e) => { e.preventDefault(); desk?.send('tray:menu'); });

// 시작: 마이크를 켜고 호출어 대기
(async () => {
  try {
    applySettings(await api.settings());
    await engine.micOn();
    // 처음 실행할 때 한 번만 사용법 안내 ("그만"이라고 하면 멈춤)
    let guided = false;
    try { guided = !!localStorage.getItem('jarvis-guided'); localStorage.setItem('jarvis-guided', '1'); } catch { /* */ }
    if (!guided && !new URLSearchParams(location.search).has('noguide')) {
      desk?.send('overlay:request-mode', 'hologram');
      engine.speak(GUIDE_TEXT).finally(() => { if (engine.state === 'speaking') engine.standby(false); });
    }
  } catch (e: any) { showError('마이크를 켤 수 없습니다: ' + e.message); }
  stateEl.textContent = engine.stateLabel(engine.state);
})();
