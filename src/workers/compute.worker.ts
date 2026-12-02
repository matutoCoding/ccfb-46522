/**
 * 计算 Web Worker：风蚀推演 / 稳定性分析 / OBJ 体素化。
 * 重算全部在此线程，主线程只负责编辑与渲染，保证编辑不卡。
 * 结果中的大型 Uint8Array 缓冲以 Transferable 回传。
 */
import { runSimulation, runTwiceForVerify } from '../core/simulation';
import { analyzeStability } from '../core/stability';
import { voxelizeObjText } from '../core/obj';
import type { WorkerRequest, WorkerResponse, WorkerProgress } from './protocol';

const scope = self as unknown as Worker;

function post(msg: WorkerResponse | WorkerProgress, transfer: Transferable[] = []): void {
  (scope as unknown as { postMessage: (m: unknown, t?: Transferable[]) => void }).postMessage(msg, transfer);
}

scope.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    if (req.type === 'simulate') {
      const progress = (pct: number, message: string): void => {
        const p: WorkerProgress = { type: 'progress', jobId: req.jobId, pct, message };
        post(p);
      };

      if (req.verify) {
        const t0 = performance.now();
        const { a, b, reproducible } = runTwiceForVerify(req.field, { ...req.config, onProgress: progress });
        const elapsedMs = Math.round(performance.now() - t0);
        const transfer: Transferable[] = collectBuffers(a);
        const res: WorkerResponse = {
          type: 'sim-result', jobId: req.jobId, ok: true, result: a,
          verify: { reproducible, hashA: a.resultHash, hashB: b.resultHash, elapsedMs },
        };
        // b 的缓冲不回传（仅用于比对），随 Worker 内存回收
        post(res, transfer);
      } else {
        const result = runSimulation(req.field, { ...req.config, onProgress: progress });
        const transfer = collectBuffers(result);
        const res: WorkerResponse = { type: 'sim-result', jobId: req.jobId, ok: true, result };
        post(res, transfer);
      }
      return;
    }

    if (req.type === 'analyze') {
      const report = analyzeStability(req.field, req.material);
      const res: WorkerResponse = { type: 'analyze-result', jobId: req.jobId, ok: true, report };
      post(res, [report.riskMask.buffer as ArrayBuffer]);
      return;
    }

    if (req.type === 'voxelize-obj') {
      const v = voxelizeObjText(req.text);
      const res: WorkerResponse = {
        type: 'obj-result', jobId: req.jobId, ok: true,
        field: { occ: v.occ, glue: v.glue, wet: v.wet, wear: v.wear },
        triangles: v.triangles, voxels: v.voxels,
      };
      post(res, [v.occ.buffer, v.glue.buffer, v.wet.buffer, v.wear.buffer]);
      return;
    }
  } catch (err) {
    const res: WorkerResponse = {
      type: 'error',
      jobId: (req as { jobId: number }).jobId,
      ok: false,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    };
    post(res);
  }
};

/** 收集 SimResult 中所有体素平面的底层缓冲用于 transfer */
function collectBuffers(r: {
  finalField: { occ: Uint8Array; glue: Uint8Array; wet: Uint8Array; wear: Uint8Array };
  weeks: Array<{ occ: Uint8Array; wear: Uint8Array; wet: Uint8Array }>;
}): Transferable[] {
  const list: Transferable[] = [
    r.finalField.occ.buffer, r.finalField.glue.buffer, r.finalField.wet.buffer, r.finalField.wear.buffer,
  ];
  for (const w of r.weeks) {
    list.push(w.occ.buffer, w.wear.buffer, w.wet.buffer);
  }
  return list;
}
