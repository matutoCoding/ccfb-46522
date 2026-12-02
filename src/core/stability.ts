/**
 * 稳定性分析（悬挑 / 薄壁自动识别与标红判据）。
 *
 * 全部为 O(N) 线扫描，可在 Web Worker 中对 209 万内网格毫秒级完成：
 *  1. 三轴连续跑长 -> 每个体素的局部壁厚，小于 THIN_WALL_VOX 标薄壁；
 *  2. 水平 X/Z 线扫描 + “下方是否有实心支撑”判定，提取：
 *     - cantilever（单侧有根）= 悬挑段，长度即最大悬挑长度；
 *     - span（两端有根）= 拱跨 / 跨空段，模板与拱架依据；
 *     段长与 allowableOverhangVox 比较，超限段进入 riskMask 与风险清单；
 *  3. light 模式供推演每日坍塌判据使用：跳过薄壁与展示段构建，
 *     只返回风险段及其扫描线索引，控制 60 天推演的开销。
 */
import {
  GRID_N as N,
  SX,
  SY,
  Z_OFF,
  CELLS,
  VOXEL_SIZE,
  vid,
  voxelCenterWorld,
} from './grid';
import type { SandMaterial, RiskItem } from './types';
import { allowableOverhangVox, THIN_WALL_VOX, materialWarnings } from './material';

export const RISK_OVERHANG = 1;
export const RISK_THIN = 2;

export interface FieldLike {
  occ: Uint8Array;
  glue?: Uint8Array;
  wet?: Uint8Array;
}

export type SegmentKind = 'cantilever' | 'span' | 'float';

export interface OverhangSegment {
  id: number;
  kind: SegmentKind;
  axis: 'x' | 'z';
  lengthVox: number;
  lengthM: number;
  tip: { x: number; y: number; z: number };
  center: { x: number; y: number; z: number };
  /** 段扫描线包含的体素下标（坍塌移除用） */
  indices: number[];
  avgGlueByte: number;
  avgWetByte: number;
  allowVox: number;
  allowM: number;
  risk: boolean;
  world: { wx: number; wy: number; wz: number };
}

export interface StabilityReport {
  solidCount: number;
  surfaceCount: number;
  maxCantileverM: number;
  maxSpanM: number;
  riskySegmentCount: number;
  thinVoxelCount: number;
  minThicknessM: number;
  riskMask: Uint8Array;
  segments: OverhangSegment[];
  riskySegments: OverhangSegment[];
  score: number;
  risks: RiskItem[];
  analysisMs: number;
}

interface ScanOptions {
  /** 推演内调用：轻量，只算风险段 */
  light?: boolean;
  topN?: number;
}

/** 三轴连续跑长计算局部厚度，thick[i]=min(runX,runY,runZ) */
function computeThickness(occ: Uint8Array): Uint8Array {
  const thick = new Uint8Array(CELLS).fill(255);

  for (let y = 0; y < N; y++) {
    for (let z = 0; z < N; z++) {
      const base = 1 + SX * (y + 1 + SY * (z + 1));
      let x = 0;
      while (x < N) {
        if (occ[base + x] !== 1) { x++; continue; }
        const a = x;
        while (x < N && occ[base + x] === 1) x++;
        const len = x - a;
        for (let k = a; k < x; k++) {
          const i = base + k;
          if (len < thick[i]) thick[i] = len;
        }
      }
    }
  }

  for (let x = 0; x < N; x++) {
    for (let z = 0; z < N; z++) {
      const base = 1 + SX * (1 + SY * (z + 1)) + x;
      let y = 0;
      while (y < N) {
        if (occ[base + y * SX] !== 1) { y++; continue; }
        const a = y;
        while (y < N && occ[base + y * SX] === 1) y++;
        const len = y - a;
        for (let k = a; k < y; k++) {
          const i = base + k * SX;
          if (len < thick[i]) thick[i] = len;
        }
      }
    }
  }

  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      const base = 1 + SX * (y + 1 + SY) + x;
      let z = 0;
      while (z < N) {
        if (occ[base + z * Z_OFF] !== 1) { z++; continue; }
        const a = z;
        while (z < N && occ[base + z * Z_OFF] === 1) z++;
        const len = z - a;
        for (let k = a; k < z; k++) {
          const i = base + k * Z_OFF;
          if (len < thick[i]) thick[i] = len;
        }
      }
    }
  }
  return thick;
}

interface LineContext {
  axis: 'x' | 'z';
  base: number;
  step: number;
  coordOf: (t: number) => { x: number; y: number; z: number };
  backedAt: (t: number) => boolean;
}

/** 主分析入口 */
export function analyzeStability(field: FieldLike, mat: SandMaterial, opts: ScanOptions = {}): StabilityReport {
  const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const light = opts.light === true;
  const topN = opts.topN ?? 12;
  const occ = field.occ;
  const glue = field.glue;
  const wet = field.wet;

  const riskMask = new Uint8Array(CELLS);
  const allSegments: OverhangSegment[] = [];
  const riskySegments: OverhangSegment[] = [];
  let segId = 1;
  let solidCount = 0;
  let surfaceCount = 0;

  for (let i = 0; i < CELLS; i++) {
    if (occ[i] !== 1) continue;
    solidCount++;
    if (
      occ[i - 1] !== 1 || occ[i + 1] !== 1 ||
      occ[i - SX] !== 1 || occ[i + SX] !== 1 ||
      occ[i - Z_OFF] !== 1 || occ[i + Z_OFF] !== 1
    ) {
      surfaceCount++;
    }
  }

  // ---- 薄壁（轻量模式跳过） ----
  let thinVoxelCount = 0;
  let minThicknessM = 0;
  if (!light) {
    const thick = computeThickness(occ);
    let minThick = 255;
    for (let i = 0; i < CELLS; i++) {
      if (occ[i] === 1 && thick[i] < THIN_WALL_VOX) {
        riskMask[i] |= RISK_THIN;
        thinVoxelCount++;
        if (thick[i] < minThick) minThick = thick[i];
      }
    }
    if (minThick !== 255) minThicknessM = Math.round(minThick * VOXEL_SIZE * 1000) / 1000;
  }

  /** 评估一个无支撑段，返回组装好的段（light 下仅风险段会被调用方保留） */
  const buildSegment = (
    ctx: LineContext,
    u0: number,
    u1: number,
    kind: SegmentKind,
    rootLeft: boolean,
  ): OverhangSegment => {
    const lengthVox = u1 - u0 + 1;
    let gSum = 0, wSum = 0;
    const indices: number[] = [];
    for (let k = u0; k <= u1; k++) {
      const i = ctx.base + k * ctx.step;
      indices.push(i);
      if (glue) gSum += glue[i];
      if (wet) wSum += wet[i];
    }
    const avgGlueByte = Math.round(gSum / lengthVox);
    const avgWetByte = Math.round(wSum / lengthVox);
    const allowVox = allowableOverhangVox(mat, avgGlueByte, avgWetByte);
    const risk = lengthVox > allowVox;

    const midT = Math.floor((u0 + u1) / 2);
    const center = ctx.coordOf(midT);
    // 悬臂尖端 = 自由端；span 取扫描末端（仅展示用）
    const tipT = kind === 'cantilever' ? (rootLeft ? u1 : u0) : u1;
    const tip = ctx.coordOf(tipT);
    const wc = voxelCenterWorld(center.x, center.y, center.z);

    return {
      id: segId++,
      kind,
      axis: ctx.axis,
      lengthVox,
      lengthM: lengthVox * VOXEL_SIZE,
      tip,
      center,
      indices,
      avgGlueByte,
      avgWetByte,
      allowVox,
      allowM: allowVox * VOXEL_SIZE,
      risk,
      world: { wx: wc.wx, wy: wc.wy, wz: wc.wz },
    };
  };

  const scanAxis = (axis: 'x' | 'z'): void => {
    for (let li = 0; li < N * N; li++) {
      let ctx: LineContext;
      if (axis === 'x') {
        const y = Math.floor(li / N);
        const z = li % N;
        const base = 1 + SX * (y + 1 + SY * (z + 1));
        ctx = {
          axis, base, step: 1,
          coordOf: (t) => ({ x: t, y, z }),
          backedAt: (t) => (y === 0 ? true : occ[base + t - SX] === 1),
        };
      } else {
        const x = Math.floor(li / N);
        const y = li % N;
        const base = 1 + SX * (y + 1 + SY) + x;
        ctx = {
          axis, base, step: Z_OFF,
          coordOf: (t) => ({ x, y, z: t }),
          backedAt: (t) => (y === 0 ? true : occ[base + t * Z_OFF - SX] === 1),
        };
      }

      let t = 0;
      while (t < N) {
        if (occ[ctx.base + t * ctx.step] !== 1) { t++; continue; }
        const runA = t;
        while (t < N && occ[ctx.base + t * ctx.step] === 1) t++;
        const runB = t - 1;

        let u = runA;
        while (u <= runB) {
          if (ctx.backedAt(u)) { u++; continue; }
          const u0 = u;
          while (u <= runB && !ctx.backedAt(u)) u++;
          const u1 = u - 1;

          const rootLeft = u0 > runA && ctx.backedAt(u0 - 1);
          const rootRight = u1 < runB && ctx.backedAt(u1 + 1);
          if (!rootLeft && !rootRight) continue; // 横截面，由另一轴捕获
          const kind: SegmentKind = rootLeft && rootRight ? 'span' : 'cantilever';

          const seg = buildSegment(ctx, u0, u1, kind, rootLeft);
          allSegments.push(seg);
          if (seg.risk) riskySegments.push(seg);

          if (seg.risk && !light) {
            if (kind === 'cantilever') {
              for (const idx of seg.indices) {
                const c = decodeIdx(idx);
                let yy = c.y;
                while (yy < N) {
                  const j = vid(c.x, yy, c.z);
                  if (occ[j] !== 1) break;
                  riskMask[j] |= RISK_OVERHANG;
                  yy++;
                }
              }
            } else {
              for (const idx of seg.indices) riskMask[idx] |= RISK_OVERHANG;
            }
          }
        }
      }
    }
  };
  scanAxis('x');
  scanAxis('z');

  // ---- 特征级合并：平行扫描线上的同构件段聚为一个特征 ----
  const features = mergeSegments(allSegments, mat);
  const mergedRisky = features.filter((f) => f.risk);

  // ---- 汇总（基于合并后的构件特征） ----
  let maxCantileverM = 0;
  let maxSpanM = 0;
  for (const s of features) {
    if (s.kind === 'cantilever' && s.lengthM > maxCantileverM) maxCantileverM = s.lengthM;
    if (s.kind === 'span' && s.lengthM > maxSpanM) maxSpanM = s.lengthM;
  }

  const picked = [...features].sort((a, b) => b.lengthVox - a.lengthVox).slice(0, topN);

  // ---- 风险文案（仅完整分析） ----
  const risks: RiskItem[] = [];
  if (!light) {
    let rid = 1;
    const riskySorted = [...mergedRisky].sort((a, b) => b.lengthM - a.lengthM);
    for (const s of riskySorted.slice(0, 8)) {
      const excess = ((s.lengthM - s.allowM) / Math.max(0.01, s.allowM)) * 100;
      if (s.kind === 'cantilever') {
        risks.push({
          id: `R-OH-${rid++}`,
          level: excess > 60 || s.lengthM > 1.0 ? 'high' : 'medium',
          category: '悬挑',
          title: `悬挑长度 ${s.lengthM.toFixed(2)}m 超过当前材料允许值 ${s.allowM.toFixed(2)}m`,
          detail:
            `位置约 (x=${s.tip.x}, y=${s.tip.y}, z=${s.tip.z}) 体素坐标，轴向 ${s.axis.toUpperCase()}；` +
            `段内平均喷胶 ${(s.avgGlueByte / 255 * 100).toFixed(0)}%、含水 ${(s.avgWetByte / 255 * 100).toFixed(0)}%；` +
            `超限约 ${excess.toFixed(0)}%。风蚀淘空根部后存在坍塌风险。`,
          suggestion:
            '缩短挑出长度，或在挑板下增设模板与支撑（拆模顺序中最后拆除）；' +
            '对该区域手动刷喷胶加固（建议胶层强度 ≥ 60%）并提高拌合加胶比例。',
        });
      } else {
        risks.push({
          id: `R-SP-${rid++}`,
          level: s.lengthM > 1.2 ? 'high' : 'medium',
          category: '拱跨模板',
          title: `跨空段长度 ${s.lengthM.toFixed(2)}m，需拱架 / 模板支撑`,
          detail:
            `位置约 (x=${s.center.x}, y=${s.center.y}, z=${s.center.z})，轴向 ${s.axis.toUpperCase()}；` +
            `当前材料自立允许跨长约 ${s.allowM.toFixed(2)}m。`,
          suggestion:
            '堆塑时按分层工序支设拱架与模板，分层夯实完成且喷胶固化 24h 后，' +
            '按“后支先拆、承重最后”顺序拆除拱架。',
        });
      }
    }
    if (thinVoxelCount > 0) {
      risks.push({
        id: `R-TH-${rid++}`,
        level: minThicknessM <= 0.12 || thinVoxelCount > 20000 ? 'high' : 'medium',
        category: '薄壁',
        title: `检出薄壁区域 ${thinVoxelCount.toLocaleString()} 个体素，最小壁厚约 ${minThicknessM.toFixed(2)}m`,
        detail: `壁厚阈值 ${(THIN_WALL_VOX * VOXEL_SIZE).toFixed(2)}m（${THIN_WALL_VOX} 体素）；薄壁在风蚀与雨水冲刷下最先缺损。`,
        suggestion: '加厚薄壁至 ≥0.24m，或在薄壁两侧对称喷胶加固；雕刻时避免连续细脊。',
      });
    }
    for (const w of materialWarnings(mat)) {
      risks.push({
        id: `R-MA-${rid++}`,
        level: 'low',
        category: '材料',
        title: '沙料配合参数提示',
        detail: w,
        suggestion: '开工前按现场沙料实测含水率与粒径调整配合比，并做手捏成团、落地散开试验。',
      });
    }
    if (risks.length === 0) {
      risks.push({
        id: 'R-OK-1',
        level: 'low',
        category: '结构',
        title: '未检出超限悬挑与薄壁',
        detail: `最大悬挑 ${maxCantileverM.toFixed(2)}m，最大跨空 ${maxSpanM.toFixed(2)}m，最小壁厚 ${minThicknessM.toFixed(2)}m，均在当前材料模型允许范围内。`,
        suggestion: '仍需按分层夯实工序施工，并关注大风过程后的外观复查。',
      });
    }
  }

  const riskMaskCount = mergedRisky.reduce((a, s) => a + s.indices.length, 0);
  let score = 100;
  score -= mergedRisky.length * 7;
  score -= Math.min(25, (riskMaskCount / Math.max(1, solidCount)) * 100 * 1.2);
  score -= Math.min(20, (thinVoxelCount / Math.max(1, solidCount)) * 100 * 0.8);
  const worst = mergedRisky.reduce((m, s) => Math.max(m, s.lengthM / Math.max(0.01, s.allowM)), 1);
  score -= Math.min(20, (worst - 1) * 14);
  score = Math.round(Math.max(5, Math.min(100, score)));

  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

  return {
    solidCount,
    surfaceCount,
    maxCantileverM: Math.round(maxCantileverM * 1000) / 1000,
    maxSpanM: Math.round(maxSpanM * 1000) / 1000,
    riskySegmentCount: mergedRisky.length,
    thinVoxelCount,
    minThicknessM,
    riskMask,
    segments: picked,
    riskySegments: mergedRisky,
    score,
    risks,
    analysisMs: Math.round(elapsed * 10) / 10,
  };
}

/**
 * 特征级聚类合并：平行扫描线上对同一构件的重复段（如拱墙 12 个 z 层
 * 各自扫出的拱跨、阳台宽度方向 28 条 z 线扫出的悬挑）合并为一个特征。
 * 聚类条件：同 kind + 同轴向 + 中心距离 ≤ 14 体素。
 */
function mergeSegments(segs: OverhangSegment[], mat: SandMaterial): OverhangSegment[] {
  interface Cluster {
    kind: SegmentKind;
    axis: 'x' | 'z';
    members: OverhangSegment[];
    cx: number; cy: number; cz: number;
    n: number;
  }
  const sorted = [...segs].sort((a, b) => b.lengthVox - a.lengthVox);
  const clusters: Cluster[] = [];
  for (const s of sorted) {
    let c = clusters.find(
      (cl) =>
        cl.kind === s.kind &&
        cl.axis === s.axis &&
        Math.hypot(cl.cx - s.center.x, cl.cy - s.center.y, cl.cz - s.center.z) <= 14,
    );
    if (!c) {
      c = { kind: s.kind, axis: s.axis, members: [], cx: s.center.x, cy: s.center.y, cz: s.center.z, n: 0 };
      clusters.push(c);
    }
    c.members.push(s);
    // 滚动质心
    c.cx = (c.cx * c.n + s.center.x) / (c.n + 1);
    c.cy = (c.cy * c.n + s.center.y) / (c.n + 1);
    c.cz = (c.cz * c.n + s.center.z) / (c.n + 1);
    c.n++;
  }

  return clusters.map((c) => {
    const longest = c.members[0]; // sorted desc，首个即最长
    const indexSet = new Set<number>();
    let gSum = 0, wSum = 0, lenSum = 0;
    for (const m of c.members) {
      for (const idx of m.indices) indexSet.add(idx);
      gSum += m.avgGlueByte * m.lengthVox;
      wSum += m.avgWetByte * m.lengthVox;
      lenSum += m.lengthVox;
    }
    const avgGlueByte = Math.round(gSum / Math.max(1, lenSum));
    const avgWetByte = Math.round(wSum / Math.max(1, lenSum));
    const allowVox = allowableOverhangVox(mat, avgGlueByte, avgWetByte);
    const lengthVox = longest.lengthVox;
    const center = { x: Math.round(c.cx), y: Math.round(c.cy), z: Math.round(c.cz) };
    const wc = voxelCenterWorld(center.x, center.y, center.z);
    return {
      id: longest.id,
      kind: c.kind,
      axis: c.axis,
      lengthVox,
      lengthM: lengthVox * VOXEL_SIZE,
      tip: longest.tip,
      center,
      indices: [...indexSet],
      avgGlueByte,
      avgWetByte,
      allowVox,
      allowM: allowVox * VOXEL_SIZE,
      risk: lengthVox > allowVox,
      world: { wx: wc.wx, wy: wc.wy, wz: wc.wz },
    } satisfies OverhangSegment;
  });
}

/** 下标 -> 内网格坐标（仅用于掩码向上标记，局部热路径外） */
function decodeIdx(i: number): { x: number; y: number; z: number } {
  const iz = Math.floor(i / Z_OFF);
  const rem = i - iz * Z_OFF;
  const iy = Math.floor(rem / SX);
  const ix = rem - iy * SX;
  return { x: ix - 1, y: iy - 1, z: iz - 1 };
}
