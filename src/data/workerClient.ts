// sim.worker 的主线程客户端：Promise 化 + 进度回调 + 缓冲克隆/转移。
import { EROSION_ENGINE } from '../core/erosion';
import type { RunErosionInput } from '../core/erosion';
import type { ErosionResult, StabilityResult, GridDim, SandMaterial } from '../core/types';

export interface ProgressInfo { day: number; total: number; phase: string }

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  onProgress?: (p: ProgressInfo) => void;
}

class SimWorkerClient {
  private worker: Worker | null = null;
  private jobId = 0;
  private pending = new Map<number, Pending>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('../workers/sim.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as {
        type: string; jobId: number;
        result?: ErosionResult | StabilityResult;
        message?: string;
        day?: number; total?: number; phase?: string;
      };
      const p = this.pending.get(msg.jobId);
      if (!p) return;
      if (msg.type === 'progress') {
        p.onProgress?.({ day: msg.day ?? 0, total: msg.total ?? 60, phase: msg.phase ?? '' });
      } else if (msg.type === 'erosion-done' || msg.type === 'analysis-done') {
        this.pending.delete(msg.jobId);
        p.resolve(msg.result);
      } else if (msg.type === 'error') {
        this.pending.delete(msg.jobId);
        p.reject(new Error(msg.message || 'Worker 计算失败'));
      }
    };
    w.onerror = (e) => {
      for (const [, p] of this.pending) p.reject(new Error(e.message || 'Worker 运行错误'));
      this.pending.clear();
    };
    this.worker = w;
    return w;
  }

  /** 运行风蚀推演。输入数组会被克隆后转移给 Worker，调用方数组不受影响。 */
  runErosion(input: RunErosionInput, onProgress?: (p: ProgressInfo) => void): Promise<ErosionResult> {
    const w = this.ensureWorker();
    const id = ++this.jobId;
    // 克隆后转移：引擎就地修改的是 Worker 内副本
    const voxCopy = input.vox.slice();
    const glueCopy = input.glue.slice();
    const payload = {
      type: 'erosion-run', jobId: id,
      input: { ...input, vox: voxCopy, glue: glueCopy, onProgress: undefined },
    };
    return new Promise<ErosionResult>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      w.postMessage(payload, [voxCopy.buffer, glueCopy.buffer]);
    });
  }

  /** 稳定性分析（在 Worker 中做距离场与风险清单）。 */
  analyze(
    vox: Uint8Array, glue: Uint8Array | null, grid: GridDim, material: SandMaterial,
    limits?: { overhangLimitM?: number; thinLimitM?: number },
  ): Promise<StabilityResult> {
    const w = this.ensureWorker();
    const id = ++this.jobId;
    const voxCopy = vox.slice();
    const glueCopy = glue ? glue.slice() : null;
    const payload = {
      type: 'analyze', jobId: id,
      vox: voxCopy, glue: glueCopy, grid, material,
      overhangLimitM: limits?.overhangLimitM, thinLimitM: limits?.thinLimitM,
    };
    const transfers: ArrayBuffer[] = [voxCopy.buffer];
    if (glueCopy) transfers.push(glueCopy.buffer);
    return new Promise<StabilityResult>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      w.postMessage(payload, transfers);
    });
  }

  get engine(): string { return EROSION_ENGINE; }
}

export const simClient = new SimWorkerClient();
