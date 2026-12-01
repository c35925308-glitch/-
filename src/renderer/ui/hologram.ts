// Three.js / WebGL 홀로그램. 실제 마이크·음성 출력 데이터로만 움직인다 (가짜 파형 없음).
import * as THREE from 'three';
import type { ThemeSettings } from '../../shared/settings';

export interface HologramSource {
  levels(): { mic: number; out: number };
  spectrum(): Uint8Array;
}

function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Hologram {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private root = new THREE.Group();
  private rings: Array<{ obj: THREE.Object3D; speed: number; axis: 'z' | 'x' | 'y' }> = [];
  private bars: THREE.InstancedMesh;
  private barCount = 72;
  private particles: THREE.Points;
  private particleBase: Float32Array;
  private core: THREE.Group;
  private coreGlow: THREE.Sprite;
  private halo: THREE.Sprite;
  private mats: THREE.Material[] = [];
  private colorables: Array<{ m: any; shade: number }> = [];
  private raf = 0;
  private t0 = performance.now();
  private appearT = 0; // 0 → 1 등장 진행
  private target = 1;
  private theme: ThemeSettings;
  private dummy = new THREE.Object3D();
  private smoothMic = 0;
  private smoothOut = 0;
  state = 'standby';

  constructor(private canvas: HTMLCanvasElement, private src: HologramSource, theme: ThemeSettings) {
    this.theme = theme;
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: false });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0x000000, 0);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
    this.camera.position.set(0, 0, 12.5); // 바깥 링+스펙트럼(반지름 약 4.8)이 화면 안에 들어오도록
    this.scene.add(this.root);
    const tex = glowTexture();

    const lineMat = (shade: number, opacity: number) => {
      const m = new THREE.MeshBasicMaterial({ transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      this.mats.push(m); this.colorables.push({ m, shade });
      return m;
    };
    const ringSeg = (r: number, w: number, a0: number, len: number, mat: THREE.Material) => new THREE.Mesh(new THREE.RingGeometry(r - w / 2, r + w / 2, 128, 1, a0, len), mat);

    // 바깥 눈금 링
    const ticks = new THREE.Group();
    const tickMat = lineMat(0.4, 0.8);
    for (let i = 0; i < 120; i++) {
      const long = i % 10 === 0;
      const geo = new THREE.PlaneGeometry(long ? 0.03 : 0.014, long ? 0.18 : 0.09);
      const m = new THREE.Mesh(geo, tickMat);
      const a = (i / 120) * Math.PI * 2;
      m.position.set(Math.cos(a) * 3.55, Math.sin(a) * 3.55, 0);
      m.rotation.z = a + Math.PI / 2;
      ticks.add(m);
    }
    this.addRing(ticks, 0.05, 'z');
    // 두꺼운 아크 링
    const arcs = new THREE.Group();
    const arcMat = lineMat(0, 0.95);
    for (let k = 0; k < 3; k++) arcs.add(ringSeg(3.1, 0.13, (k * 2 * Math.PI) / 3, Math.PI / 1.9, arcMat));
    this.addRing(arcs, -0.12, 'z');
    // 점선 링
    const dashed = new THREE.Group();
    const dashMat = lineMat(0.1, 0.85);
    for (let k = 0; k < 36; k++) dashed.add(ringSeg(2.65, 0.04, (k / 36) * Math.PI * 2, (Math.PI * 2) / 36 * 0.62, dashMat));
    this.addRing(dashed, 0.2, 'z');
    // 기울어진 3D 링 (입체 홀로그램)
    const tilt1 = ringSeg(2.25, 0.025, 0, Math.PI * 2, lineMat(0.5, 0.7));
    tilt1.rotation.x = 1.2;
    const g1 = new THREE.Group(); g1.add(tilt1);
    this.addRing(g1, 0.35, 'y');
    const tilt2 = ringSeg(2.0, 0.02, 0, Math.PI * 1.6, lineMat(0.7, 0.6));
    tilt2.rotation.y = 1.25;
    const g2 = new THREE.Group(); g2.add(tilt2);
    this.addRing(g2, -0.28, 'x');
    const inner = new THREE.Group();
    const innerMat = lineMat(0.6, 0.8);
    inner.add(ringSeg(1.75, 0.03, 0, Math.PI * 2, innerMat));
    inner.add(ringSeg(1.6, 0.08, 0.3, Math.PI * 0.8, innerMat));
    inner.add(ringSeg(1.6, 0.08, Math.PI + 0.3, Math.PI * 0.8, innerMat));
    this.addRing(inner, -0.4, 'z');

    // 실제 음성 스펙트럼 막대 링
    const barMat = lineMat(0.2, 0.9);
    this.bars = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.06, 1), barMat, this.barCount);
    this.root.add(this.bars);

    // 삼각형 에너지 코어
    this.core = new THREE.Group();
    const tri = (r: number) => { const s = new THREE.Shape(); for (let i = 0; i < 3; i++) { const a = Math.PI / 2 + (i * 2 * Math.PI) / 3; i ? s.lineTo(Math.cos(a) * r, Math.sin(a) * r) : s.moveTo(Math.cos(a) * r, Math.sin(a) * r); } s.closePath(); return s; };
    const triOutline = (r: number, w: number, mat: THREE.Material) => { const s = tri(r + w); s.holes.push(new THREE.Path(tri(r).getPoints())); return new THREE.Mesh(new THREE.ShapeGeometry(s), mat); };
    this.core.add(triOutline(1.05, 0.07, lineMat(0, 1)));
    this.core.add(triOutline(0.85, 0.035, lineMat(0.6, 0.9)));
    const fill = new THREE.Mesh(new THREE.ShapeGeometry(tri(0.82)), lineMat(-0.5, 0.35));
    this.core.add(fill);
    const coreMat = new THREE.SpriteMaterial({ map: tex, color: 0xffffff, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
    this.mats.push(coreMat);
    this.coreGlow = new THREE.Sprite(coreMat);
    this.coreGlow.scale.set(1.2, 1.2, 1);
    this.coreGlow.position.y = -0.05;
    this.core.add(this.coreGlow);
    this.root.add(this.core);

    const haloMat = new THREE.SpriteMaterial({ map: tex, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0.35 });
    this.mats.push(haloMat); this.colorables.push({ m: haloMat, shade: 0 });
    this.halo = new THREE.Sprite(haloMat);
    this.halo.scale.set(9, 9, 1);
    this.root.add(this.halo);

    // 데이터 입자
    const N = 700;
    this.particleBase = new Float32Array(N * 4);
    const pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      this.particleBase[i * 4] = 1.2 + Math.random() * 3.4; // 반지름
      this.particleBase[i * 4 + 1] = Math.random() * Math.PI * 2; // 각도
      this.particleBase[i * 4 + 2] = (Math.random() - 0.5) * 1.4; // z
      this.particleBase[i * 4 + 3] = 0.2 + Math.random() * 0.8; // 속도
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pm = new THREE.PointsMaterial({ size: 0.06, map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.9 });
    this.mats.push(pm); this.colorables.push({ m: pm, shade: 0.5 });
    this.particles = new THREE.Points(pg, pm);
    this.root.add(this.particles);

    this.setTheme(theme);
    this.resize();
    window.addEventListener('resize', this.resize);
    this.loop();
  }

  private addRing(obj: THREE.Object3D, speed: number, axis: 'z' | 'x' | 'y') { this.root.add(obj); this.rings.push({ obj, speed, axis }); }

  setTheme(t: ThemeSettings) {
    this.theme = t;
    const base = new THREE.Color(t.color);
    for (const { m, shade } of this.colorables) {
      const c = base.clone();
      if (shade > 0) c.lerp(new THREE.Color(0xffffff), shade);
      else if (shade < 0) c.multiplyScalar(1 + shade);
      m.color = c;
    }
    (this.halo.material as THREE.SpriteMaterial).opacity = 0.12 + 0.3 * t.glow;
    this.particles.visible = t.particles;
  }

  /** 등장 연출 (로고 확대 → 발광 → 링 회전 → 입자) */
  appear() { this.target = 1; if (this.appearT > 0.95) this.appearT = 0.35; }
  disappear() { this.target = 0; }
  setVisibleImmediate(v: boolean) { this.appearT = v ? 1 : 0; this.target = v ? 1 : 0; }

  private resize = () => {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  /** 최근에 실제로 그린 시각 (프레임 제한용) */
  private lastDraw = 0;

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    // 화면에 보이지 않으면(작은 로고 모드에서 숨겨진 캔버스, 사라진 홀로그램) 그리지 않는다
    const hidden = this.canvas.offsetParent === null || (this.target === 0 && this.appearT < 0.01);
    if (hidden) { (this as any)._last = now; return; }
    // 대기 중이고 소리가 없으면 초당 30번만 그린다 (음성 인식과 CPU를 나눠 쓰도록, iPhone 배터리 절약)
    const idle = this.state === 'standby' && Math.max(this.smoothMic, this.smoothOut) < 0.02 && Math.abs(this.target - this.appearT) < 0.01;
    if (idle && now - this.lastDraw < 32) return;
    this.lastDraw = now;
    const dt = Math.min(0.05, (now - (this as any)._last || 16) / 1000);
    (this as any)._last = now;
    const t = (now - this.t0) / 1000;
    const { mic, out } = this.src.levels();
    this.smoothMic += (mic - this.smoothMic) * 0.25;
    this.smoothOut += (out - this.smoothOut) * 0.3;
    const energy = Math.max(this.smoothMic, this.smoothOut);
    this.appearT += (this.target - this.appearT) * Math.min(1, dt * 3.2);
    const a = this.appearT;
    const ease = 1 - Math.pow(1 - a, 3);
    const scale = this.theme.logoScale * (0.25 + 0.75 * ease) * (1 + energy * 0.06);
    this.root.scale.setScalar(scale);
    this.root.visible = a > 0.01;
    const sp = this.theme.rotationSpeed * (1 + energy * 2.5) * (this.state === 'thinking' ? 2.2 : 1);
    for (const r of this.rings) {
      if (r.axis === 'z') r.obj.rotation.z += r.speed * sp * dt;
      else if (r.axis === 'y') r.obj.rotation.y += r.speed * sp * dt;
      else r.obj.rotation.x += r.speed * sp * dt;
    }
    // 링은 등장 단계에서 순차적으로 나타남
    for (const m of this.mats) { const mm = m as any; mm._base ??= mm.opacity; mm.opacity = mm._base * Math.min(1, ease * 1.3) * (0.55 + 0.45 * this.theme.glow); }
    // 코어 발광: 실제 출력/마이크 에너지
    const pulse = 1 + energy * 1.4 + (this.state === 'thinking' ? Math.sin(t * 6) * 0.08 : 0);
    this.coreGlow.scale.setScalar(1.1 * pulse + 0.4 * this.theme.glow);
    this.core.scale.setScalar(1 + energy * 0.12);
    (this.halo.material as THREE.SpriteMaterial).opacity = (0.1 + 0.28 * this.theme.glow) * ease * (1 + energy);

    // 스펙트럼 막대: 실제 주파수 데이터
    const spec = this.src.spectrum();
    const useBins = Math.floor(spec.length * 0.6);
    for (let i = 0; i < this.barCount; i++) {
      const half = this.barCount / 2;
      const k = i < half ? i : this.barCount - 1 - i; // 좌우 대칭
      const v = spec.length ? spec[Math.floor((k / half) * useBins)] / 255 : 0;
      const len = 0.02 + v * 0.85;
      const ang = (i / this.barCount) * Math.PI * 2 + Math.PI / 2;
      const r = 3.85 + len / 2;
      this.dummy.position.set(Math.cos(ang) * r, Math.sin(ang) * r, 0);
      this.dummy.rotation.set(0, 0, ang - Math.PI / 2);
      this.dummy.scale.set(1, len, 1);
      this.dummy.updateMatrix();
      this.bars.setMatrixAt(i, this.dummy.matrix);
    }
    this.bars.instanceMatrix.needsUpdate = true;

    // 입자: 에너지가 높을수록 빠르게, 바깥으로
    const pos = this.particles.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const N = arr.length / 3;
    for (let i = 0; i < N; i++) {
      const b = i * 4;
      this.particleBase[b + 1] += dt * this.particleBase[b + 3] * 0.25 * sp;
      const rr = this.particleBase[b] * (0.4 + 0.6 * ease) + energy * 0.5 * this.particleBase[b + 3];
      arr[i * 3] = Math.cos(this.particleBase[b + 1]) * rr;
      arr[i * 3 + 1] = Math.sin(this.particleBase[b + 1]) * rr;
      arr[i * 3 + 2] = this.particleBase[b + 2];
    }
    pos.needsUpdate = true;
    this.root.rotation.x = Math.sin(t * 0.3) * 0.08;
    this.root.rotation.y = Math.cos(t * 0.25) * 0.1;
    this.renderer.render(this.scene, this.camera);
  };

  dispose() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.resize);
    this.renderer.dispose();
  }
}
