// 全局核心数据类型（纯 TS，不依赖 DOM / three，可在 Worker 与 Node 冒烟脚本中复用）

/** 体素网格维度；vs 为单个体素边长（米） */
export interface GridDim {
  nx: number;
  ny: number;
  nz: number;
  /** 体素边长（米） */
  vs: number;
}

/** 沙料工艺参数 */
export interface SandMaterial {
  /** 含水率 %（质量含水率） */
  moisture: number;
  /** 粒径 mm（典型粒径 d50） */
  particleSize: number;
  /** 加胶比例 %（胶液占干沙质量比） */
  glueRatio: number;
  /** 湿态堆积密度 t/m³（由参数估算，可手改） */
  density: number;
}

/** 单日气象记录（60 天 = 两个月） */
export interface WeatherDay {
  /** 第几天，0..59 */
  day: number;
  /** 风向（气象学角度，度）：风向来向，0=北，90=东，180=南，270=西 */
  dir: number;
  /** 10m 高度平均风速 m/s */
  speed: number;
  /** 阵风风速 m/s */
  gust: number;
  /** 日降雨量 mm */
  rain: number;
  /** 日平均气温 ℃ */
  temp: number;
}

export interface WeatherSequence {
  id: string;
  name: string;
  /** 生成种子（自定义序列也带一个，用于任何随机扰动） */
  seed: number;
  days: WeatherDay[];
  builtin?: boolean;
  note?: string;
}

/** 作品元数据 */
export interface WorkMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  grid: GridDim;
  material: SandMaterial;
  description: string;
  builtin?: boolean;
  /** 内置示例的生成种子 */
  genSeed?: number;
}

/** 作品完整记录（vox / glue 为按 idx = x + nx*(z + nz*y) 排列的 Uint8） */
export interface WorkRecord extends WorkMeta {
  /** 占用：1 = 实沙，0 = 空 */
  vox: Uint8Array;
  /** 喷胶加固场：0..255 涂刷强度 */
  glue: Uint8Array;
}

/** 周帧统计 */
export interface FrameStats {
  day: number;
  label: string;
  occupied: number;
  removedCum: number;
  maxOverhangM: number;
  overhangPos: VoxelPos | null;
  thinMinM: number;
  stabilityScore: number;
  /** 当前地表湿润度 0..1（驱动颜色/质感） */
  wet: number;
  /** 近 3 日降雨 mm（驱动雨粒子） */
  rainRecent: number;
  hash: string;
}

export interface VoxelPos {
  x: number;
  y: number;
  z: number;
}

/** 一个周快照 */
export interface ErosionFrame extends FrameStats {
  vox: Uint8Array;
}

/** 风蚀推演完整结果 */
export interface ErosionResult {
  engine: string;
  seed: number;
  configFingerprint: string;
  durationMs: number;
  frames: ErosionFrame[];
  finalHash: string;
  /** 逐日统计（60 条），供图表 */
  daily: DailyStat[];
  material: SandMaterial;
  sequenceName: string;
  sequenceSeed: number;
}

export interface DailyStat {
  day: number;
  speed: number;
  gust: number;
  dir: number;
  rain: number;
  moisture: number;
  removed: number;
  collapsed: number;
  occupied: number;
  windLoad: number;
}

export interface StabilityMetrics {
  volume: number;
  occupied: number;
  /** 最大悬挑长度（米） */
  maxOverhangM: number;
  maxOverhangVox: number;
  overhangTip: VoxelPos | null;
  overhangAnchor: VoxelPos | null;
  /** 最薄壁厚（米） */
  thinMinM: number;
  thinVox: number;
  overhangCount: number;
  thinCount: number;
  /** 综合稳定评分 0..100 */
  score: number;
  level: 'safe' | 'watch' | 'danger';
  /** 本次分析使用的限值（米） */
  overhangLimitM: number;
  thinLimitM: number;
  items: RiskItem[];
}

export interface RiskItem {
  kind: 'overhang' | 'thin';
  severity: 'high' | 'medium' | 'low';
  valueM: number;
  limitM: number;
  pos: VoxelPos;
  world: [number, number, number];
  suggestion: string;
}

export interface StabilityResult extends StabilityMetrics {
  flags: Uint8Array;
}

/** 工序 / 模板计划 */
export interface ProcessPlan {
  liftM: number;
  liftVox: number;
  panelLenM: number;
  layers: LayerPlan[];
  steps: ProcessStep[];
  panels: FormPanel[];
  removal: RemovalItem[];
  totalHours: number;
  notes: string[];
}

export interface LayerPlan {
  layer: number; // 0 起，自下而上
  yBottomM: number;
  yTopM: number;
  volumeM3: number;
  sandT: number;
  perimeterM: number;
  panelCount: number;
  passes: number;
  moistureLow: number;
  moistureHigh: number;
  voxCount: number;
}

export interface ProcessStep {
  id: string;
  phase: string;
  title: string;
  detail: string;
  minutes: number;
  resource: string;
  check: string;
}

export interface FormPanel {
  id: string;
  layer: number;
  side: 'N' | 'E' | 'S' | 'W';
  index: number;
  lengthM: number;
  world: [number, number, number];
}

export interface RemovalItem {
  seq: number;
  panelId: string;
  layer: number;
  side: string;
  rule: string;
  prereq: string;
}

/** IndexedDB 中保存的推演运行记录（frames 的 vox 会被结构化克隆） */
export interface RunRecord {
  id: string;
  workId: string;
  createdAt: number;
  seed: number;
  engine: string;
  sequenceId: string;
  sequenceName: string;
  fingerprint: string;
  durationMs: number;
  finalHash: string;
  daily: DailyStat[];
  frames: Array<Omit<ErosionFrame, 'vox'> & { vox: Uint8Array }>;
}

export interface AnalysisRecord {
  id: string;
  workId: string;
  createdAt: number;
  source: 'current' | 'run';
  sourceDay?: number;
  metrics: StabilityMetrics;
  flags: Uint8Array;
}
