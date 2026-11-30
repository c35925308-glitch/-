// 작은 원형 위젯용 SVG 로고 (CSS 애니메이션 + 실제 음성 레벨 반응)
import { jarvisLogoSvg } from '../../shared/logo';
import type { ThemeSettings } from '../../shared/settings';

export function mountLogo(el: HTMLElement, theme: ThemeSettings) {
  const render = (t: ThemeSettings) => {
    el.innerHTML = jarvisLogoSvg({ color: t.color, glow: t.glow, animated: true, background: 'none', idPrefix: 'wl' });
    el.style.setProperty('--j-color', t.color);
    el.style.setProperty('--j-speed', String(t.rotationSpeed || 0.0001));
    el.style.setProperty('--j-scale', String(t.logoScale));
    el.style.setProperty('--j-glow', String(t.glow));
  };
  render(theme);
  return {
    setTheme: render,
    /** 실제 레벨(0~1)을 CSS 변수로 전달 */
    setLevel(level: number) { el.style.setProperty('--j-level', level.toFixed(3)); },
  };
}

export const LOGO_CSS = `
.jlogo svg{width:100%;height:100%;overflow:visible;transform:scale(calc(var(--j-scale,0.9) * (1 + var(--j-level,0) * 0.08)));transition:transform .08s}
.jlogo .j-ring{transform-origin:256px 256px;transform-box:view-box}
.jlogo .j-r1{animation:jspin calc(60s / var(--j-speed,1)) linear infinite}
.jlogo .j-r2{animation:jspin calc(24s / var(--j-speed,1)) linear infinite reverse}
.jlogo .j-r3{animation:jspin calc(18s / var(--j-speed,1)) linear infinite}
.jlogo .j-r4{animation:jspin calc(30s / var(--j-speed,1)) linear infinite reverse}
.jlogo .j-r5{animation:jspin calc(12s / var(--j-speed,1)) linear infinite}
.jlogo .j-particles{transform-origin:256px 256px;transform-box:view-box;animation:jspin calc(90s / var(--j-speed,1)) linear infinite;opacity:calc(.5 + var(--j-level,0))}
.jlogo .j-core{transform-origin:256px 256px;transform-box:view-box;transform:scale(calc(1 + var(--j-level,0) * .25));filter:brightness(calc(1 + var(--j-level,0) * 1.2))}
.jlogo .j-halo{opacity:calc(.5 + var(--j-level,0) * 1.5)}
@keyframes jspin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.jlogo *{animation:none!important}}
`;
