/**
 * 主线程计算客户端：封装 compute.worker 的请求 / 进度 / 结果。
 * Vite 会把 `new Worker(new URL(...), { type: 'module' })` 打包为独立 worker。
 */
import type { FieldArrays, SandMaterial } from '../core/types';
import type { SimConfig, SimResult } from '../core/simulation';
import type { StabilityReport } from '../core/stability';
import type { WorkerRequest, WorkerResponse, WorkerProgress } from '../workers/protocol';

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  onProgress?: (pct: number, message: string) => void;
}

export interface SimulateOutcome {
  result: SimResult;
  verify?: { reproducible: boolean; hashA: string; hashB: string; elapsedMs: number };
}

export class ComputeClient {
  private worker: Worker;
  private pending = new Map<number, Pending>();
  private nextId = 1;

  constructor() {
    this.worker = new Worker(new URL('../workers/compute.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse | WorkerProgress>) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        this.pending.get(msg.jobId)?.onProgress?.(msg.pct, msg.message);
        return;
      }
      const p = this.pending.get(msg.jobId);
      if (!p) return;
      this.pending.delete(msg.jobId);
      if (msg.type === 'error') {
        p.reject(new Error(msg.error));
      } else if (msg.type === 'sim-result') {
        p.resolve({ result: msg.result, verify: msg.verify } satisfies SimulateOutcome);
      } else if (msg.type === 'analyze-result') {
        p.resolve(msg.report satisfies StabilityReport);
      } else if (msg.type === 'obj-result') {
        p.resolve({ field: msg.field, triangles: msg.triangles, voxels: msg.voxels });
      }
    };
    this.worker.onerror = (e) => {
      const err = new Error(`Worker 错误: ${e.message ?? 'unknown'}`);
      for (const [, p] of this.pending) p.reject(err);
      this.pending.clear();
    };
  }

  private send<T>(req: WorkerRequest, onProgress?: (pct: number, message: string) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = this.nextId++;
      (req as { jobId: number }).jobId = id;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      this.worker.postMessage(req);
    });
  }

  simulate(
    field: FieldArrays,
    config: Omit<SimConfig, 'onProgress'>,
    opts: { verify?: boolean; onProgress?: (pct: number, message: string) => void } = {},
  ): Promise<SimulateOutcome> {
    return this.send<SimulateOutcome>(
      { type: 'simulate', jobId: 0, field, config, verify: opts.verify ?? false },
      opts.onProgress,
    );
  }

  analyze(field: FieldArrays, material: SandMaterial): Promise<StabilityReport> {
    return this.send<StabilityReport>({ type: 'analyze', jobId: 0, field, material });
  }

  voxelizeObj(text: string, fileName: string): Promise<{ field: FieldArrays; triangles: number; voxels: number }> {
    return this.send({ type: 'voxelize-obj', jobId: 0, text, fileName });
  }

  dispose(): void {
    this.worker.terminate();
    this.pending.clear();
  }
}

/** 全局单例（整个应用一个 Worker，任务串行由消息队列自然排队） */
export const compute = new ComputeClient();
