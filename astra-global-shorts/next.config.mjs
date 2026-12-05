import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  // 엔진은 Node 전용(ffmpeg, whisper.cpp, ONNX Runtime) 이므로 서버 번들에서 제외
  serverExternalPackages: ['onnxruntime-node', '@huggingface/transformers', 'sharp'],
  poweredByHeader: false,
  devIndicators: false,
  outputFileTracingRoot: here,
  // 타입 검사는 `npm run typecheck` 로 따로 실행 (빌드 시간 단축)
  typescript: { ignoreBuildErrors: true },
  eslint: { ignoreDuringBuilds: true },
  webpack: (config) => {
    config.resolve = config.resolve || {};
    config.resolve.alias = { ...(config.resolve.alias || {}), '@': here };
    config.externals = config.externals || [];
    config.externals.push({ 'node:sqlite': 'commonjs node:sqlite' });
    return config;
  },
};
export default nextConfig;
