// 마이크 입력과 자비스 음성 출력. 홀로그램은 여기서 측정한 실제 음량/주파수로 움직인다.

export class AudioHub {
  ctx: AudioContext;
  micAnalyser: AnalyserNode;
  outAnalyser: AnalyserNode;
  outGain: GainNode;
  private stream: MediaStream | null = null;
  private worklet: AudioWorkletNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private workletLoaded = false;
  private current: AudioBufferSourceNode | null = null;
  onFrame: ((f: Float32Array) => void) | null = null;
  /** 브라우저 음성(speechSynthesis) 사용 시: 실제 단어 경계 이벤트로만 출력 레벨을 표시 */
  private browserSpeechPulse = 0;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.micAnalyser = this.ctx.createAnalyser();
    this.micAnalyser.fftSize = 512;
    this.micAnalyser.smoothingTimeConstant = 0.6;
    this.outAnalyser = this.ctx.createAnalyser();
    this.outAnalyser.fftSize = 512;
    this.outAnalyser.smoothingTimeConstant = 0.5;
    this.outGain = this.ctx.createGain();
    // 자비스 출력 볼륨만 조절 (Windows 전체 볼륨은 변경하지 않음)
    this.outGain.connect(this.outAnalyser);
    this.outAnalyser.connect(this.ctx.destination);
  }

  get micOn() { return !!this.stream; }

  async resume() { if (this.ctx.state !== 'running') await this.ctx.resume(); }

  async startMic(o: { echoCancellation: boolean; noiseSuppression: boolean; deviceId?: string }) {
    if (this.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('이 브라우저는 마이크를 지원하지 않습니다 (iPhone은 HTTPS 연결이 필요합니다)');
    await this.resume();
    this.stream = await navigator.mediaDevices.getUserMedia({
      // 고른 마이크가 없어졌으면(뽑힘 등) 기본 마이크를 쓰도록 exact가 아닌 ideal로 요청
      audio: { echoCancellation: o.echoCancellation, noiseSuppression: o.noiseSuppression, autoGainControl: true, channelCount: 1, ...(o.deviceId ? { deviceId: { ideal: o.deviceId } } : {}) },
    });
    if (!this.workletLoaded) {
      await this.ctx.audioWorklet.addModule(new URL('./capture-worklet.js', location.href).href);
      this.workletLoaded = true;
    }
    this.src = this.ctx.createMediaStreamSource(this.stream);
    // 저역 잡음(에어컨, 진동) 제거
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 80;
    this.worklet = new AudioWorkletNode(this.ctx, 'jarvis-capture');
    this.worklet.port.onmessage = (e) => this.onFrame?.(e.data as Float32Array);
    this.src.connect(hp);
    hp.connect(this.micAnalyser);
    hp.connect(this.worklet);
    // 워클릿이 동작하도록 무음으로 연결
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.worklet.connect(mute).connect(this.ctx.destination);
  }

  stopMic() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    try { this.src?.disconnect(); this.worklet?.disconnect(); } catch { /* */ }
    this.src = null;
    this.worklet = null;
  }

  setVolume(v: number) { this.outGain.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), this.ctx.currentTime, 0.05); }

  /** WAV 재생. 끝나면 resolve, 중단되면 'stopped' */
  async play(wav: ArrayBuffer): Promise<'ended' | 'stopped'> {
    await this.resume();
    const buf = await this.ctx.decodeAudioData(wav.slice(0));
    this.stopPlayback();
    return new Promise((resolve) => {
      const node = this.ctx.createBufferSource();
      node.buffer = buf;
      node.connect(this.outGain);
      this.current = node;
      let stopped = false;
      (node as any)._stop = () => { stopped = true; };
      node.onended = () => { if (this.current === node) this.current = null; resolve(stopped ? 'stopped' : 'ended'); };
      node.start();
    });
  }

  /** 서버 음성 엔진이 없을 때: 브라우저 내장 한국어 음성 */
  speakBrowser(text: string, o: { speed: number; volume: number; deep: boolean }): Promise<'ended' | 'stopped'> {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window)) return resolve('ended');
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ko-KR';
      const voices = speechSynthesis.getVoices().filter((v) => v.lang.replace('_', '-').startsWith('ko'));
      const male = voices.find((v) => /male|남|injoon|minsu|seoyeon?/i.test(v.name) && !/female|여/i.test(v.name));
      if (male || voices[0]) u.voice = male ?? voices[0];
      u.rate = o.speed;
      u.pitch = o.deep ? 0.55 : 1;
      u.volume = o.volume;
      let stopped = false;
      u.onboundary = () => { this.browserSpeechPulse = 1; };
      u.onend = () => resolve(stopped ? 'stopped' : 'ended');
      u.onerror = () => { stopped = true; resolve('stopped'); };
      (this as any)._browserUtter = () => { stopped = true; };
      speechSynthesis.speak(u);
    });
  }

  /** 알림음 (실제 합성음, 자비스 볼륨 적용) */
  async chime() {
    await this.resume();
    const t = this.ctx.currentTime;
    for (const [i, f] of [880, 1320, 1760].entries()) {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.18);
      g.gain.linearRampToValueAtTime(0.35, t + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.18 + 0.35);
      o.connect(g).connect(this.outGain);
      o.start(t + i * 0.18);
      o.stop(t + i * 0.18 + 0.4);
    }
    await new Promise((r) => setTimeout(r, 800));
  }

  stopPlayback() {
    if (this.current) {
      (this.current as any)._stop?.();
      try { this.current.stop(); } catch { /* */ }
      this.current = null;
    }
    if ('speechSynthesis' in window && speechSynthesis.speaking) { (this as any)._browserUtter?.(); speechSynthesis.cancel(); }
  }

  get isPlaying() { return !!this.current || ('speechSynthesis' in window && speechSynthesis.speaking); }

  private tmp = new Uint8Array(256);
  private level(an: AnalyserNode) {
    const d = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(d);
    let s = 0;
    for (let i = 0; i < d.length; i++) s += d[i] * d[i];
    return Math.sqrt(s / d.length);
  }
  /** 홀로그램용 실제 레벨 (0~1) */
  levels() {
    const mic = this.micOn ? Math.min(1, this.level(this.micAnalyser) * 8) : 0;
    let out = Math.min(1, this.level(this.outAnalyser) * 5);
    if (this.browserSpeechPulse > 0) { out = Math.max(out, this.browserSpeechPulse * 0.6); this.browserSpeechPulse *= 0.9; if (this.browserSpeechPulse < 0.02) this.browserSpeechPulse = 0; }
    return { mic, out };
  }
  /** 주파수 스펙트럼 (0~255), 출력 중이면 출력, 아니면 마이크 */
  spectrum(): Uint8Array {
    const an = this.current ? this.outAnalyser : this.micAnalyser;
    if (this.tmp.length !== an.frequencyBinCount) this.tmp = new Uint8Array(an.frequencyBinCount);
    if (!this.current && !this.micOn) { this.tmp.fill(0); return this.tmp; }
    an.getByteFrequencyData(this.tmp);
    return this.tmp;
  }
}
