import { defineConfig } from 'vite';

// 沙雕设计与风蚀推演系统 —— Vite 配置
// 重计算（风蚀推演 / 稳定性分析 / OBJ 体素化）全部在 Web Worker 中运行。
export default defineConfig({
  base: './',
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
    sourcemap: false,
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
  },
});
