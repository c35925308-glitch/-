// AudioWorklet: 마이크 입력을 16kHz 모노로 변환하여 20ms(320샘플) 단위로 전달
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0;
    this.out = new Float32Array(320);
    this.n = 0;
    this.prev = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const ch = input[0];
    // 선형 보간 다운샘플링 (간단한 저역 통과: 직전 샘플과 평균)
    for (let i = 0; i < ch.length; i++) {
      const s = (ch[i] + this.prev) * 0.5;
      this.prev = ch[i];
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        this.out[this.n++] = s;
        if (this.n === 320) {
          this.port.postMessage(this.out.slice(0));
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('jarvis-capture', CaptureProcessor);
