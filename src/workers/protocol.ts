/**
 * Worker 消息协议（主线程 ComputeClient 与 compute.worker 共用）。
 * 所有重计算（风蚀推演 / 稳定性分析 / OBJ 体素化）都经此协议在 Worker 执行。
 */
import type { FieldArrays, SandMaterial, WeatherDay } from '../core/types';
import type { SimConfig, SimResult } from '../core/simulation';
import type { StabilityReport } from '../core/stability';

export type WorkerRequest =
  | {
      type: 'simulate';
      jobId: number;
      field: FieldArrays;
      config: Omit<SimConfig, 'onProgress'>;
      verify: boolean;
    }
  | {
      type: 'analyze';
      jobId: number;
      field: FieldArrays;
      material: SandMaterial;
    }
  | {
      type: 'voxelize-obj';
      jobId: number;
      text: string;
      fileName: string;
    };

export type WorkerProgress = {
  type: 'progress';
  jobId: number;
  pct: number;
  message: string;
};

export type WorkerResponse =
  | {
      type: 'sim-result';
      jobId: number;
      ok: true;
      result: SimResult;
      verify?: { reproducible: boolean; hashA: string; hashB: string; elapsedMs: number };
    }
  | { type: 'analyze-result'; jobId: number; ok: true; report: StabilityReport }
  | { type: 'obj-result'; jobId: number; ok: true; field: FieldArrays; triangles: number; voxels: number }
  | { type: 'error'; jobId: number; ok: false; error: string };

export type { WeatherDay };
