// 沙料工艺参数 -> 风蚀抗性 / 结构黏结的经验模型。
// 单位：moisture %（质量含水率），particleSize mm（d50），glueRatio %（胶/干沙）。
import { clamp } from './util';

/** 粒径可蚀性系数：细颗粒（~0.15mm）最易被风搬运；粗颗粒抗起动但整体松散 */
export function particleErodibility(dmm: number): number {
  const peak = 0.16;
  const z = (dmm - peak) / 0.13;
  return clamp(0.55 + 0.95 * Math.exp(-z * z), 0.5, 1.5);
}

/** 含水率带来的水膜黏结力 0..1：6~15% 最佳；过干黏结极低；饱和后略降 */
export function moistureCohesion(moisturePct: number): number {
  const m = clamp(moisturePct, 0, 25);
  // 以 10% 为最优的钟形
  const z = (m - 10) / 7;
  return clamp(0.12 + 0.88 * Math.exp(-z * z * 0.9), 0.08, 1);
}

/**
 * 单个体素的综合抗蚀/抗塌能力 0..0.98。
 * @param glueField 该体素喷胶强度 0..1（手工刷选区域）
 * @param wet01 当前湿润度（雨后表层），略增黏结但降低风蚀起动
 */
export function voxelResistance(moisturePct: number, glueRatioPct: number, glueField: number, wet01 = 0): number {
  const mCoh = moistureCohesion(moisturePct);
  const bulkGlue = clamp(glueRatioPct / 5, 0, 1);          // 拌和加胶的整体贡献
  const paintGlue = clamp(glueField, 0, 1);               // 局部喷胶
  const wetBoost = wet01 * 0.12;
  const r = 0.1 + 0.34 * mCoh + 0.22 * bulkGlue + 0.42 * paintGlue + wetBoost;
  return clamp(r, 0.02, 0.97);
}

/** 材料允许的最大悬挑长度（米）——用于稳定性判定与坍塌阈值 */
export function allowableOverhangM(moisturePct: number, glueRatioPct: number, avgGlue01 = 0): number {
  const m = moistureCohesion(moisturePct);
  const v = 0.1 + 0.22 * m + 0.09 * clamp(glueRatioPct / 5, 0, 1) + 0.3 * clamp(avgGlue01, 0, 1);
  return clamp(v, 0.1, 1.1);
}

/** 建议最小壁厚（米），随材料黏结变化 */
export function minWallThicknessM(moisturePct: number, glueRatioPct: number): number {
  const m = moistureCohesion(moisturePct);
  return clamp(0.34 - 0.12 * m - 0.05 * clamp(glueRatioPct / 5, 0, 1), 0.16, 0.36);
}

/** 估算湿沙堆积密度 t/m³ */
export function estimateDensity(moisturePct: number): number {
  return Math.round((1.52 + clamp(moisturePct, 0, 20) * 0.012) * 100) / 100;
}

/** 分层夯实遍数建议（含水率越低、粒径越粗，需要越多遍） */
export function compactionPasses(moisturePct: number, particleSizeMm: number): number {
  let p = 3;
  if (moisturePct < 6) p += 2;
  else if (moisturePct < 8) p += 1;
  if (particleSizeMm > 0.4) p += 1;
  if (moisturePct > 18) p -= 1;
  return clamp(p, 2, 6);
}

/** 风蚀起动风速（m/s，10m 高度），随粒径/含水率变化 */
export function thresholdWindSpeed(moisturePct: number, particleSizeMm: number): number {
  return clamp(4.2 + particleSizeMm * 2.2 + moisturePct * 0.06, 4.0, 8.5);
}
