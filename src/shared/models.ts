// whisper 음성 인식 모델 목록과 PC 성능에 맞는 모델 추천

export interface WhisperModelInfo { file: string; label: string; sizeMB: number; accuracy: number; speed: number }

export const WHISPER_MODELS: WhisperModelInfo[] = [
  { file: 'ggml-base.bin', label: '가벼움 (base)', sizeMB: 148, accuracy: 1, speed: 4 },
  { file: 'ggml-small.bin', label: '보통 (small)', sizeMB: 488, accuracy: 2, speed: 3 },
  { file: 'ggml-large-v3-turbo-q5_0.bin', label: '정확함 (large-v3-turbo)', sizeMB: 574, accuracy: 4, speed: 2 },
];

export interface ModelStats { model: string; count: number; avgRtf: number }

/**
 * 추천 규칙
 * - 실제 측정값(처리 시간 ÷ 말한 시간 = RTF)이 3회 이상 있으면 그것을 우선 사용
 *   - 지금 모델이 충분히 빠르고(RTF < 0.25) 더 정확한 모델이 있으면 한 단계 위를 추천
 *   - 지금 모델이 느리면(RTF > 0.8) 한 단계 아래를 추천 (대답이 늦어지므로)
 * - 측정값이 없으면 CPU 코어 수와 메모리로 추천
 */
export function recommendModel(o: { cpus: number; ramGB: number; current: string; stats?: ModelStats[] }): { model: string; reason: string } {
  const idx = Math.max(0, WHISPER_MODELS.findIndex((m) => m.file === o.current));
  const cur = o.stats?.find((s) => s.model === o.current && s.count >= 3);
  if (cur) {
    const rtf = cur.avgRtf;
    if (rtf < 0.25 && idx < WHISPER_MODELS.length - 1 && o.ramGB >= 8) {
      const up = WHISPER_MODELS[idx + 1];
      return { model: up.file, reason: `지금 모델은 말한 시간의 ${Math.round(rtf * 100)}%만에 인식할 만큼 여유가 있습니다. 더 정확한 ${up.label} 모델을 추천합니다.` };
    }
    if (rtf > 0.8 && idx > 0) {
      const down = WHISPER_MODELS[idx - 1];
      return { model: down.file, reason: `지금 모델은 인식이 느립니다 (말한 시간의 ${Math.round(rtf * 100)}%). 대답이 빨라지도록 ${down.label} 모델을 추천합니다.` };
    }
    return { model: o.current, reason: `지금 모델이 이 PC에 잘 맞습니다 (인식 시간: 말한 시간의 ${Math.round(rtf * 100)}%).` };
  }
  // 실측(4코어 CPU): small은 말한 시간의 약 56%, large-v3-turbo는 약 470% → 그래픽카드 없는 PC에서는 코어가 많아야 turbo가 실용적
  if (o.cpus >= 12 && o.ramGB >= 16) return { model: 'ggml-large-v3-turbo-q5_0.bin', reason: `CPU ${o.cpus}코어, 메모리 ${o.ramGB}GB로 성능이 충분합니다. 발음이 독특하거나 작은 목소리도 잘 알아듣는 정확한 모델을 추천합니다.` };
  if (o.cpus <= 2 || o.ramGB < 6) return { model: 'ggml-base.bin', reason: `CPU ${o.cpus}코어, 메모리 ${o.ramGB}GB로 가벼운 모델을 추천합니다 (정확도는 낮음).` };
  return { model: 'ggml-small.bin', reason: `CPU ${o.cpus}코어, 메모리 ${o.ramGB}GB에 맞는 보통 모델을 추천합니다. 몇 번 대화하면 실제 속도를 재서 다시 추천합니다.` };
}
