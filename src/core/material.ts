/**
 * 沙料参数与力学 / 抗蚀强度模型。
 *
 * 模型为工程估算级（用于方案比选与交底，不替代结构工程师计算）：
 * 以“等效临界风速 Uth”统一表达含水率、粒径、加胶比例、夯实度与
 * 局部喷胶、风化程度对抗风蚀能力的影响；悬挑允许长度由同一组
 * 强度因子推导，保证“编辑标红”和“推演坍塌”使用同一套判据。
 */
import type { SandMaterial } from './types';

export const DEFAULT_MATERIAL: SandMaterial = {
  moisturePct: 6.5,
  grainMm: 0.28,
  gluePct: 1.2,
  compaction: 0.9,
  sandColor: '#d8b37a',
};

/** 内置测试作品各自的沙料配合（自造测试数据） */
export const MATERIAL_PRESETS: Record<string, SandMaterial> = {
  castle: { moisturePct: 7.0, grainMm: 0.26, gluePct: 0.8, compaction: 0.92, sandColor: '#d9b47c' },
  wave: { moisturePct: 8.2, grainMm: 0.22, gluePct: 2.4, compaction: 0.88, sandColor: '#e0c188' },
  lighthouse: { moisturePct: 6.0, grainMm: 0.34, gluePct: 1.0, compaction: 0.95, sandColor: '#cf9f63' },
};

/** 干燥松散中细沙的起动临界风速（m/s，10m 高度近似） */
export const BASE_THRESHOLD_WIND = 7.0;

export interface StrengthFactors {
  grain: number;
  moisture: number;
  glueMix: number;
  compaction: number;
  /** 综合强度乘子（>=1 越强） */
  overall: number;
}

/** 由材料参数计算各强度因子（wet01 / localGlue01 / wear01 为体素局部状态 0..1） */
export function strengthFactors(
  mat: SandMaterial,
  wet01: number = mat.moisturePct / 12,
  localGlue01: number = 0,
  wear01: number = 0,
): StrengthFactors {
  // 粒径：越粗越难起动（0.1mm 细沙 ~0.88×，0.6mm 粗沙 ~1.28×）
  const grain = 0.8 + 0.8 * mat.grainMm;
  // 含水率：湿沙粘结增强（w=0.5 → 1.55×，饱和 → 2.1×）
  const moisture = 1 + 1.1 * Math.min(1, Math.max(0, wet01));
  // 拌合加胶比例
  const glueMix = 1 + mat.gluePct * 0.16;
  // 分层夯实度
  const compaction = 0.85 + 0.3 * mat.compaction;
  // 局部喷胶（手动刷选区域），最强约 4×
  const glueLocal = 1 + localGlue01 * 3.0;
  // 风化老化使表面变弱（最多 -25%）
  const wear = 1 - 0.25 * Math.min(1, wear01);
  const overall = grain * moisture * glueMix * compaction * glueLocal * wear;
  return { grain, moisture, glueMix, compaction, overall };
}

/** 体素级等效抗蚀临界风速 Uth（m/s） */
export function thresholdWind(
  mat: SandMaterial,
  wetByte: number,
  glueByte: number,
  wearByte: number,
): number {
  const f = strengthFactors(
    mat,
    wetByte / 255,
    glueByte / 255,
    wearByte / 255,
  );
  return BASE_THRESHOLD_WIND * f.overall;
}

/**
 * 悬挑 / 跨度允许长度（体素数）。
 * 与风蚀判据同源：材料越湿、胶越多、夯得越实，允许挑出越长。
 * @param avgGlueByte 段内平均喷胶强度 0..255
 * @param avgWetByte  段内平均含水状态 0..255（推演中为真实值；编辑态为 0）
 */
export function allowableOverhangVox(
  mat: SandMaterial,
  avgGlueByte: number,
  avgWetByte: number,
): number {
  // 编辑态 wet 平面为 0 时，用录入含水率补一个基线
  const wetEff = Math.min(1, Math.max(avgWetByte / 255, mat.moisturePct / 12) + mat.moisturePct / 100 * 0.18);
  const base = 4 + Math.round(5 * mat.compaction); // 夯实基础 8~9 体素
  const mixGlue = Math.round(mat.gluePct * 2.0); // 拌合胶 +0~16
  const localGlue = Math.round((avgGlueByte / 255) * 10); // 刷胶 +0~10
  const moisture = Math.round(wetEff * 3); // 含水 +0~3
  return base + mixGlue + localGlue + moisture;
}

/** 薄壁判定厚度阈值（体素）：< 4 体素 ≈ 0.24m 视为薄壁 */
export const THIN_WALL_VOX = 4;

/** 材料参数合理性提示（风险清单用） */
export function materialWarnings(mat: SandMaterial): string[] {
  const w: string[] = [];
  if (mat.moisturePct < 5) w.push(`含水率 ${mat.moisturePct}% 偏低，沙粒粘结不足，夯实易松散、风蚀加剧`);
  if (mat.moisturePct > 9) w.push(`含水率 ${mat.moisturePct}% 偏高，分层易滑移、成型后收缩开裂`);
  if (mat.grainMm < 0.15) w.push(`粒径 ${mat.grainMm}mm 偏细，干燥后极易被风起动，建议掺配中沙`);
  if (mat.grainMm > 0.6) w.push(`粒径 ${mat.grainMm}mm 偏粗，表面颗粒易脱落、雕刻细节保留差`);
  if (mat.gluePct <= 0.2) w.push('拌合加胶比例极低，悬挑与薄壁部位需依靠表面喷胶加固');
  if (mat.compaction < 0.8) w.push(`夯实度 ${(mat.compaction * 100).toFixed(0)}% 偏低，分层强度与抗风能力不足`);
  return w;
}

/** hex 沙色 -> [r,g,b] 0..1（供 three 顶点色 / Canvas 缩略图共用） */
export function hexToRgb01(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0.85, 0.7, 0.48];
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
