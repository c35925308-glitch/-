import { defineConfig } from 'vitest/config';
// 테스트 파일을 하나씩 실행: 여러 파일이 각자 whisper.cpp를 띄워 CPU를 나눠 쓰면 음성 인식이 수십 초씩 늦어져
// 시간 초과가 생긴다 (CI에서 발견). 순서대로 실행하면 느리지만 결과가 안정적이다.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], testTimeout: 60000, hookTimeout: 120000, fileParallelism: false } });
