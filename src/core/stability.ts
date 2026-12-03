// 稳定性 / 几何风险分析：
//  - 悬挑：逐层计算“到下一层实沙 footprint 的水平曼哈顿距离场”，超过材料允许值即标红；
//  - 薄壁：3D 曼哈顿距离场 + 脊线（局部厚度极大值）估计构件厚度，过薄即标红；
//  - 输出风险清单、评分与可用于 3D 叠加的 flags（bit0=悬挑, bit1=薄壁）。
import type {
  GridDim, StabilityResult, StabilityMetrics, RiskItem, SandMaterial, VoxelPos,
} from './types';
import { allowableOverhangM, minWallThicknessM } from './sand';
import { voxelCenterWorld } from './voxel';
import { clamp } from './util';

export const FLAG_OVERHANG = 1;
export const FLAG_THIN = 2;

const INF = 1_000_000;

/** 3D 曼哈顿距离场：每个体素到最近空体素（含网格外部）的步数。空体素为 0。 */
export function distanceToEmpty3D(vox: Uint8Array, g: GridDim): Int32Array {
  const { nx, ny, nz } = g;
  const N = nx * ny * nz;
  const d = new Int32Array(N);
  for (let i = 0; i < N; i++) d[i] = vox[i] ? INF : 0;

  // 正向扫描（y 外循环、z 中、x 内），从已扫描的 -x / -z / -y 松弛
  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      const base = nx * (z + nz * y);
      for (let x = 0; x < nx; x++) {
        const i = base + x;
        if (d[i] === 0) continue;
        let best = d[i];
        if (x > 0) { const c = d[i - 1] + 1; if (c < best) best = c; }
        else { best = Math.min(best, 1); } // 网格外视为空，一步之遥
        if (z > 0) { const c = d[i - nx] + 1; if (c < best) best = c; }
        else { best = Math.min(best, 1); }
        if (y > 0) { const c = d[i - nx * nz] + 1; if (c < best) best = c; }
        else { best = Math.min(best, 1); }
        d[i] = best;
      }
    }
  }
  // 反向扫描
  for (let y = ny - 1; y >= 0; y--) {
    for (let z = nz - 1; z >= 0; z--) {
      const base = nx * (z + nz * y);
      for (let x = nx - 1; x >= 0; x--) {
        const i = base + x;
        if (d[i] === 0) continue;
        let best = d[i];
        if (x < nx - 1) { const c = d[i + 1] + 1; if (c < best) best = c; }
        else { best = Math.min(best, 1); }
        if (z < nz - 1) { const c = d[i + nx] + 1; if (c < best) best = c; }
        else { best = Math.min(best, 1); }
        if (y < ny - 1) { const c = d[i + nx * nz] + 1; if (c < best) best = c; }
        else { best = Math.min(best, 1); }
        d[i] = best;
      }
    }
  }
  return d;
}

/**
 * 计算第 y 层每个 (x,z) 位置到“第 y-1 层实沙”的 2D 曼哈顿距离（体素单位）。
 * y=0 时全部为 0（直接落于地面）。结果写入 out（长度 nx*nz）。
 */
export function cantileverLayerDT(
  vox: Uint8Array, g: GridDim, y: number, out: Int32Array,
): void {
  const { nx, nz } = g;
  const plane = nx * nz;
  if (y === 0) {
    out.fill(0);
    return;
  }
  const prevBase = nx * ((y - 1) * nz); // z=0 行起点；索引 = x + nx*(z + nz*(y-1))
  for (let z = 0; z < nz; z++) {
    const row = z * nx;
    const prevRow = prevBase + z * nx;
    for (let x = 0; x < nx; x++) {
      out[row + x] = vox[prevRow + x] ? 0 : INF;
    }
  }
  // 正向
  for (let z = 0; z < nz; z++) {
    const row = z * nx;
    for (let x = 0; x < nx; x++) {
      const p = row + x;
      if (out[p] === 0) continue;
      let best = out[p];
      if (x > 0) best = Math.min(best, out[p - 1] + 1); else best = Math.min(best, 1);
      if (z > 0) best = Math.min(best, out[p - nx] + 1); else best = Math.min(best, 1);
      out[p] = best;
    }
  }
  // 反向
  for (let z = nz - 1; z >= 0; z--) {
    const row = z * nx;
    for (let x = nx - 1; x >= 0; x--) {
      const p = row + x;
      if (out[p] === 0) continue;
      let best = out[p];
      if (x < nx - 1) best = Math.min(best, out[p + 1] + 1); else best = Math.min(best, 1);
      if (z < nz - 1) best = Math.min(best, out[p + nx] + 1); else best = Math.min(best, 1);
      out[p] = best;
    }
  }
  void plane;
}

export interface AnalyzeOptions {
  material?: SandMaterial;
  glue?: Uint8Array;
  overhangLimitM?: number;
  thinLimitM?: number;
  /** 是否生成 flags 与风险清单（周帧快照看可关闭） */
  full?: boolean;
}

export function analyzeStability(
  vox: Uint8Array, g: GridDim, opts: AnalyzeOptions = {},
): StabilityResult {
  const material = opts.material ?? { moisture: 8, particleSize: 0.22, glueRatio: 2, density: 1.6 };
  const glue = opts.glue;
  const avgGlue = glue ? averageGlue(glue, vox) : 0;
  const overhangLimitM = opts.overhangLimitM ?? allowableOverhangM(material.moisture, material.glueRatio, avgGlue);
  const thinLimitM = opts.thinLimitM ?? minWallThicknessM(material.moisture, material.glueRatio);
  const overhangLimitVox = overhangLimitM / g.vs;
  const thinHalfVox = thinLimitM / (2 * g.vs); // 脊线 d ≈ 半厚

  const N = vox.length;
  const flags = opts.full === false ? new Uint8Array(0) : new Uint8Array(N);
  let occupied = 0;
  for (let i = 0; i < N; i++) if (vox[i]) occupied++;

  // ---- 悬挑 ----
  const cant = new Int32Array(g.nx * g.nz);
  let maxOhVox = 0;
  let ohTip: VoxelPos | null = null;
  let overhangCount = 0;
  const ohItems: RiskItem[] = [];

  for (let y = 0; y < g.ny; y++) {
    cantileverLayerDT(vox, g, y, cant);
    const baseY = g.nx * g.nz * y;
    for (let z = 0; z < g.nz; z++) {
      const rowBase = baseY + z * g.nx;
      const dtRow = z * g.nx;
      for (let x = 0; x < g.nx; x++) {
        const i = rowBase + x;
        if (!vox[i]) continue;
        const c = cant[dtRow + x];
        if (c > maxOhVox) {
          maxOhVox = c;
          ohTip = { x, y, z };
        }
        if (y > 0 && c > overhangLimitVox) {
          overhangCount++;
          if (flags.length) flags[i] |= FLAG_OVERHANG;
          if (ohItems.length < 4000) {
            const w = voxelCenterWorld(g, x, y, z);
            ohItems.push({
              kind: 'overhang', severity: c > overhangLimitVox * 1.8 ? 'high' : c > overhangLimitVox * 1.3 ? 'medium' : 'low',
              valueM: round3(c * g.vs), limitM: round3(overhangLimitM),
              pos: { x, y, z }, world: [round3(w[0]), round3(w[1]), round3(w[2])],
              suggestion: overhangSuggestion(c * g.vs, overhangLimitM, material, !!glue && glue[i] > 40),
            });
          }
        }
      }
    }
  }
  const maxOverhangM = round3(maxOhVox * g.vs);

  // ---- 薄壁（距离场脊线） ----
  const d = distanceToEmpty3D(vox, g);
  let thinMinM = Infinity;
  let thinVox = 0;
  let thinCount = 0;
  const thinItems: RiskItem[] = [];
  const { nx, ny, nz } = g;
  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      const base = nx * (z + nz * y);
      for (let x = 0; x < nx; x++) {
        const i = base + x;
        if (!vox[i]) continue;
        const di = d[i];
        // 脊线：6 邻域内局部最大（高原也计），且不是深实体内部（厚度阈值附近）
        let ridge = true;
        if (x > 0 && d[i - 1] > di) ridge = false;
        else if (x < nx - 1 && d[i + 1] > di) ridge = false;
        else if (z > 0 && d[i - nx] > di) ridge = false;
        else if (z < nz - 1 && d[i + nx] > di) ridge = false;
        else if (y > 0 && d[i - nx * nz] > di) ridge = false;
        else if (y < ny - 1 && d[i + nx * nz] > di) ridge = false;
        if (!ridge) continue;
        // d=1 的脊点只是厚实体的表面/底边棱线（如大台座边缘），不作为薄壁构件；
        // 真正的薄壁（≤~4 体素厚）中脊距离场 d≥2。
        if (di < 2) continue;
        const thickM = 2 * di * g.vs;
        thinVox++;
        if (thickM < thinMinM) thinMinM = thickM;
        if (thickM <= thinLimitM * 1.15) {
          thinCount++;
          if (flags.length) flags[i] |= FLAG_THIN;
          if (thinItems.length < 4000) {
            const w = voxelCenterWorld(g, x, y, z);
            thinItems.push({
              kind: 'thin', severity: thickM < thinLimitM * 0.6 ? 'high' : thickM < thinLimitM * 0.85 ? 'medium' : 'low',
              valueM: round3(thickM), limitM: round3(thinLimitM),
              pos: { x, y, z }, world: [round3(w[0]), round3(w[1]), round3(w[2])],
              suggestion: thinSuggestion(thickM, thinLimitM, material),
            });
          }
        }
      }
    }
  }
  if (!isFinite(thinMinM)) thinMinM = 0;
  thinMinM = round3(thinMinM);

  // ---- 评分与等级 ----
  const ohRatio = overhangLimitM > 0 ? maxOverhangM / overhangLimitM : 1;
  const thinRatio = thinLimitM > 0 && thinMinM > 0 ? thinLimitM / thinMinM : 1;
  const flagRatio = occupied > 0 ? (overhangCount + thinCount) / occupied : 0;
  let score = 100
    - Math.max(0, ohRatio - 1) * 42
    - Math.max(0, thinRatio - 1) * 30
    - Math.min(18, flagRatio * 420);
  score = Math.round(clamp(score, 0, 100));
  let level: StabilityMetrics['level'] = 'safe';
  if (score < 55 || ohRatio > 1.8 || thinRatio > 2.0) level = 'danger';
  else if (score < 85 || overhangCount > 0 || thinCount > 0) level = 'watch';

  const items = [
    ...ohItems.sort((a, b) => b.valueM - a.valueM).slice(0, 12),
    ...thinItems.sort((a, b) => a.valueM - b.valueM).slice(0, 12),
  ].sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || (a.kind === 'overhang' ? -1 : 1));

  const metrics: StabilityMetrics = {
    volume: round3(occupied * g.vs ** 3),
    occupied,
    maxOverhangM: maxOverhangM,
    maxOverhangVox: maxOhVox,
    overhangTip: ohTip,
    overhangAnchor: null,
    thinMinM,
    thinVox,
    overhangCount,
    thinCount,
    score,
    level,
    overhangLimitM: round3(overhangLimitM),
    thinLimitM: round3(thinLimitM),
    items,
  };
  return { ...metrics, flags };
}

function averageGlue(glue: Uint8Array, vox: Uint8Array): number {
  return averageGlueStrength(glue, vox);
}

/** 喷胶场在实沙体素上的平均强度 0..1（用于材料允许悬挑计算） */
export function averageGlueStrength(glue: Uint8Array, vox: Uint8Array): number {
  let sum = 0, n = 0;
  for (let i = 0; i < glue.length; i++) if (vox[i] && glue[i] > 0) { sum += glue[i]; n++; }
  return n > 0 ? sum / n / 255 : 0;
}

function overhangSuggestion(v: number, limit: number, m: SandMaterial, glued: boolean): string {
  const base = `悬挑 ${v.toFixed(2)}m 超过材料允许 ${limit.toFixed(2)}m：`;
  if (glued) return base + '该区域已喷胶，建议加设竹/木支撑或内埋拉结筋，并缩短悬挑分段。';
  if (m.glueRatio < 2) return base + '建议提高加胶比例至 3%~5%、对悬挑底面手动喷胶加固，并在脱模前加临时支撑。';
  return base + '建议增设临时模板支撑、控制单层悬挑不超过 0.3m，并对迎风面补喷胶。';
}

function thinSuggestion(v: number, limit: number, m: SandMaterial): string {
  return `壁厚约 ${v.toFixed(2)}m 低于建议 ${limit.toFixed(2)}m：薄壁易被风蚀贯穿，建议加厚至 ${(limit * 1.1).toFixed(2)}m 以上、转角做圆角，并提高含水率至 9%~13% 或局部喷胶。`;
}

function severityRank(s: RiskItem['severity']): number {
  return s === 'high' ? 3 : s === 'medium' ? 2 : 1;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
