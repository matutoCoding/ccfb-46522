// 后台计算 Worker：风蚀 60 天推演、稳定性几何分析。
// 纯算法模块，不碰 DOM；进度通过 postMessage 回主线程。
import { runErosion } from '../core/erosion';
import { analyzeStability } from '../core/stability';
import type { RunErosionInput } from '../core/erosion';
import type { GridDim, SandMaterial, WeatherSequence } from '../core/types';

type WorkerRequest =
  | { type: 'erosion-run'; jobId: number; input: Omit<RunErosionInput, 'onProgress'> }
  | { type: 'analyze'; jobId: number; vox: Uint8Array; glue: Uint8Array | null; grid: GridDim; material: SandMaterial; overhangLimitM?: number; thinLimitM?: number };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type === 'erosion-run') {
    try {
      const result = runErosion({
        ...msg.input,
        onProgress: (p) => {
          ctx.postMessage({ type: 'progress', jobId: msg.jobId, ...p });
        },
      });
      const transfer: ArrayBuffer[] = [];
      for (const f of result.frames) transfer.push(f.vox.buffer as ArrayBuffer);
      ctx.postMessage({ type: 'erosion-done', jobId: msg.jobId, result }, transfer);
    } catch (err) {
      ctx.postMessage({ type: 'error', jobId: msg.jobId, message: err instanceof Error ? err.message : String(err) });
    }
  } else if (msg.type === 'analyze') {
    try {
      const result = analyzeStability(msg.vox, msg.grid, {
        material: msg.material,
        glue: msg.glue ?? undefined,
        overhangLimitM: msg.overhangLimitM,
        thinLimitM: msg.thinLimitM,
      });
      const transfer: ArrayBuffer[] = [];
      if (result.flags.byteLength > 0) transfer.push(result.flags.buffer as ArrayBuffer);
      ctx.postMessage({ type: 'analysis-done', jobId: msg.jobId, result }, transfer);
    } catch (err) {
      ctx.postMessage({ type: 'error', jobId: msg.jobId, message: err instanceof Error ? err.message : String(err) });
    }
  }
};

// 类型占位，确保 DedicatedWorkerGlobalScope 类型可用
export {};
