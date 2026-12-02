/**
 * 全局共享类型定义。
 */

/** 沙料配合参数（对应需求第 2 条：含水率 / 粒径 / 加胶比例） */
export interface SandMaterial {
  /** 含水率（质量百分比 %），沙雕夯实适宜区间约 5%~8% */
  moisturePct: number;
  /** 沙粒粒径（毫米） */
  grainMm: number;
  /** 加胶比例（质量百分比 %，胶料增强粘结） */
  gluePct: number;
  /** 分层夯实度 0..1 */
  compaction: number;
  /** 沙面基础色（sRGB hex） */
  sandColor: string;
}

/** 单日天气：风向风速序列的一个采样点 */
export interface WeatherDay {
  /** 推演第几天（0 起） */
  day: number;
  /**
   * 风向角（度）。约定为“风吹去的方向”：
   * 0° = 向 +Z（朝向初始相机），顺时针增加，90° = 向 +X。
   */
  dirDeg: number;
  /** 风速 m/s（约 10m 高度） */
  speed: number;
  /** 当日降雨量 mm */
  rainMm: number;
  /** 气温 ℃ */
  tempC: number;
}

/** 体素场的四个字节平面（填充网格下标布局，见 grid.ts） */
export interface FieldArrays {
  /** 占据：0 空 / 1 实心沙体 */
  occ: Uint8Array;
  /** 喷胶加固强度 0..255（手动刷选区域） */
  glue: Uint8Array;
  /** 表面含水状态 0..255（降雨增加、风蒸减少） */
  wet: Uint8Array;
  /** 风蚀风化 / 颜色老化 0..255 */
  wear: Uint8Array;
}

/** 三维视图着色模式 */
export type ColorMode = 'normal' | 'glue' | 'wet';

/** 风险条目（稳定性分析与风蚀推演共同产出，用于交底书与风险清单） */
export interface RiskItem {
  id: string;
  level: 'high' | 'medium' | 'low';
  /** 类别：悬挑 / 薄壁 / 拱跨模板 / 风蚀 / 降雨 / 材料 / 工序 */
  category: string;
  title: string;
  detail: string;
  suggestion: string;
}

/** 作品来源类型 */
export type WorkKind = 'builtin' | 'obj' | 'blank' | 'user';
