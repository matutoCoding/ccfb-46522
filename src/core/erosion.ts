// 风蚀推演引擎（纯函数、确定性、可在 Web Worker / Node 中运行）。
//
// 模型概览：
//  1. 体素表面集（surface set）加速：只遍历暴露体素，删除时增量维护；
//  2. 每个表面体素每日累积“风蚀磨损” wear，达到 1 即被蚀去（按体素分辨率的形貌演化）；
//  3. 风载 = 起动超额风速^2 × 风向-表面法线对准度 × 粒径可蚀性 × (1-材料抗蚀) × 确定性抖动；
//  4. 含水率随降雨/蒸发逐日演化，影响黏结与抗蚀；雨后 wet 驱动视觉质感；
//  5. 大风/暴雨日耦合“黏结 aware 坍塌”：悬挑超过材料允许值的体素按超出比例确定性断裂；
//  6. 所有随机数来自单一种子 Rng（固定遍历顺序），相同输入 => 逐字节相同结果。
import type {
  ErosionResult, ErosionFrame, DailyStat, GridDim, SandMaterial, WeatherSequence, FrameStats,
} from './types';
import { Rng, hashBytes, hashString, combineSeeds } from './rng';
import { windVector } from './weather';
import { particleErodibility, voxelResistance, allowableOverhangM, thresholdWindSpeed } from './sand';
import { analyzeStability } from './stability';
import { clamp } from './util';

export const EROSION_ENGINE = 'sandwind-voxel-1.0';

/** 风蚀速率常数（经 60 天测试序列标定：常态轻微、风暴周显著） */
const EROSION_K = 0.0032;

export interface ErosionProgress {
  day: number;
  total: number;
  phase: string;
}

export interface RunErosionInput {
  /** 工作体素（会被原地修改；调用方应传入副本或可转移的缓冲） */
  vox: Uint8Array;
  glue: Uint8Array;
  grid: GridDim;
  material: SandMaterial;
  sequence: WeatherSequence;
  /** 推演随机种子；不传则由序列/材料派生 */
  seed?: number;
  /** 快照日（含初始），默认 0 与每 7 天及最后一天 */
  frameDays?: number[];
  onProgress?: (p: ErosionProgress) => void;
}

interface SurfaceSet {
  mark: Uint8Array;
  list: number[];
}

function buildSurfaceSet(vox: Uint8Array, g: GridDim): SurfaceSet {
  const { nx, ny, nz } = g;
  const N = vox.length;
  const mark = new Uint8Array(N);
  const list: number[] = [];
  const yr = nx * nz;
  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      const base = nx * (z + nz * y);
      for (let x = 0; x < nx; x++) {
        const i = base + x;
        if (!vox[i]) continue;
        const exposed =
          (x === 0 || !vox[i - 1]) ||
          (x === nx - 1 || !vox[i + 1]) ||
          (z === 0 || !vox[i - nx]) ||
          (z === nz - 1 || !vox[i + nx]) ||
          (y === 0 || !vox[i - yr]) ||
          (y === ny - 1 || !vox[i + yr]);
        if (exposed) { mark[i] = 1; list.push(i); }
      }
    }
  }
  return { mark, list };
}

/** 删除体素并把新暴露的邻居加入表面集 */
function removeVoxel(
  vox: Uint8Array, s: SurfaceSet, i: number, g: GridDim,
): void {
  const { nx, ny, nz } = g;
  const yr = nx * nz;
  vox[i] = 0;
  s.mark[i] = 0;
  const x = i % nx;
  const z = Math.floor(i / nx) % nz;
  const y = Math.floor(i / yr);
  const tryAdd = (j: number) => {
    if (vox[j] && !s.mark[j]) { s.mark[j] = 1; s.list.push(j); }
  };
  if (x > 0) tryAdd(i - 1);
  if (x < nx - 1) tryAdd(i + 1);
  if (z > 0) tryAdd(i - nx);
  if (z < nz - 1) tryAdd(i + nx);
  if (y > 0) tryAdd(i - yr);
  if (y < ny - 1) tryAdd(i + yr);
}

function averageGlueField(glue: Uint8Array, vox: Uint8Array): number {
  let sum = 0, n = 0;
  for (let i = 0; i < glue.length; i++) if (vox[i] && glue[i] > 0) { sum += glue[i]; n++; }
  return n > 0 ? sum / n / 255 : 0;
}

/** 主入口：运行 60 天推演，返回周帧与逐日统计。 */
export function runErosion(input: RunErosionInput): ErosionResult {
  const t0 = nowMs();
  const { vox, glue, grid: g, material, sequence } = input;
  const days = sequence.days;
  const total = days.length;
  const seed = input.seed ?? combineSeeds(sequence.seed, hashString(JSON.stringify(material)), g.nx, g.ny, g.nz);
  const rng = new Rng(seed);
  const engRng = rng.fork(0x51a7); // 坍塌等次级随机
  const wear = new Float32Array(vox.length);

  const surf = buildSurfaceSet(vox, g);
  let occupied = 0;
  for (let i = 0; i < vox.length; i++) if (vox[i]) occupied++;

  const frameDays = new Set(input.frameDays ?? defaultFrameDays(total));
  const frames: ErosionFrame[] = [];
  const daily: DailyStat[] = [];
  let removedCum = 0;
  let moisture = material.moisture;
  let rain3 = 0;

  const fingerprint = makeFingerprint(input, seed);

  const takeFrame = (day: number, label: string, wet: number): void => {
    const snap = vox.slice();
    // 用完整稳定性分析得到当周几何指标（含悬挑/薄壁/评分），保证周趋势与稳定性页口径一致
    const st = analyzeStability(snap, g, { material, glue, full: false });
    const stats: FrameStats = {
      day, label,
      occupied: st.occupied,
      removedCum,
      maxOverhangM: st.maxOverhangM,
      overhangPos: st.overhangTip,
      thinMinM: st.thinMinM,
      stabilityScore: st.score,
      wet: Math.round(wet * 100) / 100,
      rainRecent: Math.round(rain3 * 10) / 10,
      hash: hashBytes(snap),
    };
    frames.push({ ...stats, vox: snap });
  };

  if (frameDays.has(0)) takeFrame(0, '初始（第0周）', wetness(moisture, 0));

  for (let d = 0; d < total; d++) {
    const wd = days[d];
    input.onProgress?.({ day: d, total, phase: '风蚀演算' });

    // ---- 含水率演化 ----
    moisture = clamp(moisture + wd.rain * 0.055 - (0.1 + wd.speed * 0.022 + Math.max(0, wd.temp - 20) * 0.028), 1, 24);
    rain3 = rain3 * 0.6 + wd.rain; // 近 3 日降雨的指数近似
    const wet = wetness(moisture, rain3);

    // ---- 风载参数 ----
    const [fromX, fromZ] = windVector(wd.dir);
    const thr = thresholdWindSpeed(moisture, material.particleSize);
    const effSpeed = wd.gust * 0.7 + wd.speed * 0.3;
    const ue = Math.max(0, effSpeed - thr);
    const power = ue * ue;
    const erod = particleErodibility(material.particleSize);
    const k = EROSION_K;

    let dayRemoved = 0;
    let loadSum = 0;
    const listLen = surf.list.length;
    for (let kIdx = 0; kIdx < listLen; kIdx++) {
      const i = surf.list[kIdx];
      if (!vox[i]) continue;
      // 该体素六个暴露面的风对准度
      const x = i % g.nx;
      const z = Math.floor(i / g.nx) % g.nz;
      const y = Math.floor(i / (g.nx * g.nz));
      let exposure = 0;
      if (x === 0 || !vox[i - 1]) exposure += Math.max(0, -fromX); // -x 面法线 (-1,0,0)
      if (x === g.nx - 1 || !vox[i + 1]) exposure += Math.max(0, fromX); // +x
      if (z === 0 || !vox[i - g.nx]) exposure += Math.max(0, -fromZ); // -z
      if (z === g.nz - 1 || !vox[i + g.nx]) exposure += Math.max(0, fromZ); // +z
      if (y === g.ny - 1 || !vox[i + g.nx * g.nz]) exposure += 0.22; // 顶面跃移轰击
      if (y === 0 || !vox[i - g.nx * g.nz]) exposure += 0.04; // 底面掏蚀
      if (exposure <= 0.001) continue;
      loadSum += exposure * power;

      const resist = voxelResistance(moisture, material.glueRatio, glue[i] / 255, wet);
      const jitter = 0.7 + 0.6 * rng.next();
      wear[i] += k * power * exposure * erod * (1 - resist) * jitter;
      if (wear[i] >= 1) {
        removeVoxel(vox, surf, i, g);
        dayRemoved++;
        occupied--;
      }
    }

    // ---- 风暴日坍塌耦合 ----
    let dayCollapsed = 0;
    if (wd.gust >= 13 || wd.rain >= 25) {
      // 坍塌删除需要同步表面集：构造一个轻量 SurfaceSet 视图复用 removeVoxel
      const collapseSurf = surf; // removeVoxel 内部会维护同一 surf
      dayCollapsed = collapsePassTracked(vox, glue, g, material, moisture, engRng, collapseSurf);
      occupied -= dayCollapsed;
      removedCum += dayCollapsed;
    }

    removedCum += dayRemoved;
    daily.push({
      day: d, speed: wd.speed, gust: wd.gust, dir: wd.dir, rain: wd.rain,
      moisture: Math.round(moisture * 100) / 100,
      removed: dayRemoved, collapsed: dayCollapsed,
      occupied, windLoad: Math.round(loadSum),
    });

    // 周快照：第 7,14,...,56 天（d===6,13,...55）以及最后一天
    const isWeekEnd = (d + 1) % 7 === 0 && d + 1 < total;
    const isFinal = d === total - 1;
    if (isWeekEnd && frameDays.has(d + 1)) {
      takeFrame(d + 1, `第 ${Math.round((d + 1) / 7)} 周`, wet);
    }
    if (isFinal && frameDays.has(total)) {
      takeFrame(total, '第 60 天（推演终态）', wet);
    }
    input.onProgress?.({ day: d + 1, total, phase: d === total - 1 ? '完成' : '风蚀演算' });
  }

  const finalHash = hashBytes(vox);
  const durationMs = nowMs() - t0;
  return {
    engine: EROSION_ENGINE,
    seed,
    configFingerprint: fingerprint,
    durationMs: Math.round(durationMs),
    frames,
    finalHash,
    daily,
    material,
    sequenceName: sequence.name,
    sequenceSeed: sequence.seed,
  };
}

/** collapsePass 的表面集感知版本（删除时增量维护表面集） */
function collapsePassTracked(
  vox: Uint8Array, glue: Uint8Array, g: GridDim,
  material: SandMaterial, moistureNow: number, rng: Rng, surf: SurfaceSet,
): number {
  const { nx, nz } = g;
  const yr = nx * nz;
  const avgGlue = averageGlueField(glue, vox);
  const limitM = allowableOverhangM(moistureNow, material.glueRatio, avgGlue);
  const allowVox = limitM / g.vs;
  const dt = new Int32Array(nx * nz);
  let collapsed = 0;
  for (let y = 1; y < g.ny; y++) {
    const prevBase = yr * (y - 1);
    for (let z = 0; z < nz; z++) {
      const row = z * nx;
      const pr = prevBase + z * nx;
      for (let x = 0; x < nx; x++) dt[row + x] = vox[pr + x] ? 0 : 1_000_000;
    }
    for (let z = 0; z < nz; z++) {
      const row = z * nx;
      for (let x = 0; x < nx; x++) {
        const p = row + x;
        if (dt[p] === 0) continue;
        if (x > 0) dt[p] = Math.min(dt[p], dt[p - 1] + 1); else dt[p] = Math.min(dt[p], 1);
        if (z > 0) dt[p] = Math.min(dt[p], dt[p - nx] + 1); else dt[p] = Math.min(dt[p], 1);
      }
    }
    for (let z = nz - 1; z >= 0; z--) {
      const row = z * nx;
      for (let x = nx - 1; x >= 0; x--) {
        const p = row + x;
        if (dt[p] === 0) continue;
        if (x < nx - 1) dt[p] = Math.min(dt[p], dt[p + 1] + 1); else dt[p] = Math.min(dt[p], 1);
        if (z < nz - 1) dt[p] = Math.min(dt[p], dt[p + nx] + 1); else dt[p] = Math.min(dt[p], 1);
      }
    }
    const baseY = yr * y;
    for (let z = 0; z < nz; z++) {
      const rowBase = baseY + z * nx;
      const dtRow = z * nx;
      for (let x = 0; x < nx; x++) {
        const i = rowBase + x;
        if (!vox[i]) continue;
        const c = dt[dtRow + x];
        if (c <= allowVox) continue;
        const exceed = (c - allowVox) / Math.max(1, allowVox);
        const p = clamp(0.22 + exceed * 0.85, 0, 0.96);
        if (rng.next() < p) {
          removeVoxel(vox, surf, i, g);
          collapsed++;
        }
      }
    }
  }
  return collapsed;
}

function wetness(moisture: number, rain3: number): number {
  return clamp(((moisture - 9) / 9) * 0.65 + Math.min(1, rain3 / 45) * 0.55, 0, 1);
}

function defaultFrameDays(total: number): number[] {
  const set = new Set<number>([0]);
  for (let d = 7; d < total; d += 7) set.add(d);
  set.add(total);
  return [...set].sort((a, b) => a - b);
}

function makeFingerprint(input: RunErosionInput, seed: number): string {
  const { grid: g, material, sequence } = input;
  const basis = JSON.stringify({
    engine: EROSION_ENGINE, seed,
    grid: g, material,
    wxSeed: sequence.seed,
    days: sequence.days.map((d) => [d.dir, d.speed, d.gust, d.rain, d.temp]),
    frameDays: input.frameDays ?? defaultFrameDays(sequence.days.length),
  });
  return hashString(basis).toString(16).padStart(8, '0');
}

function nowMs(): number {
  // Worker 与 Node 均可用 performance；兜底 Date（仅计时，不参与随机）
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}
