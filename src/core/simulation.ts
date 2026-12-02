/**
 * 风蚀推演引擎（纯函数式核心，可在 Web Worker 或 Node bench 中运行）。
 *
 * 可复现保证：
 *  - 不使用 Math.random / Date.now（耗时测量除外，不影响结果）；
 *  - 每日每体素的侵蚀判定 = hash01(seed, day, cellIndex, 盐)，无状态、
 *    与遍历顺序无关；天气序列由种子确定性生成并整体进入配置哈希；
 *  - 坍塌判据复用 stability.analyzeStability 的同一套线扫描与允许长度；
 *  - resultHash 链式覆盖配置哈希、每日指标、每周外形指纹与坍塌事件，
 *    同一配置两次运行必然得到相同哈希（Worker 的 verify 模式会实跑两遍比对）。
 *
 * 性能：60 天 × 219.7 万填充网格，主热循环为单遍 typed-array 扫描，
 * 每周 / 每日结构分析为 O(N) 线扫描；目标整机 < 60s（bench 实测）。
 */
import { GRID_N as N, SX, Z_OFF, CELLS } from './grid';
import type { FieldArrays, SandMaterial, WeatherDay } from './types';
import { hash01, hashString32, fnvChain, toHex8 } from './rng';
import { thresholdWind } from './material';
import { analyzeStability } from './stability';
import { windVector, SIM_DAYS } from './weather';

export const ALGO_VERSION = 'erosion-1.0.0';

export interface SimConfig {
  seed: number;
  days: number;
  weather: WeatherDay[];
  material: SandMaterial;
  /** 是否启用每日结构坍塌判据 */
  collapse: boolean;
  /** 进度回调（Worker 内转发为 postMessage；bench 可省略） */
  onProgress?: (pct: number, message: string) => void;
}

export interface DayMetric {
  day: number;
  dirDeg: number;
  speed: number;
  rainMm: number;
  volume: number;
  eroded: number;
  collapsed: number;
  maxCantileverM: number;
  maxSpanM: number;
  avgWet: number;
}

export interface CollapseEvent {
  day: number;
  kind: 'cantilever' | 'span';
  axis: 'x' | 'z';
  lengthM: number;
  removedVoxels: number;
  x: number;
  y: number;
  z: number;
}

export interface WeekSnapshot {
  week: number;
  day: number;
  /** 该周外形（独立缓冲，可直接建网格） */
  occ: Uint8Array;
  wear: Uint8Array;
  wet: Uint8Array;
  /** 外形指纹 */
  checksum: number;
  metric: DayMetric;
}

export interface SimSummary {
  initialVolume: number;
  finalVolume: number;
  volumeLossPct: number;
  erodedTotal: number;
  collapsedTotal: number;
  collapseEvents: number;
  maxSpeed: number;
  totalRain: number;
  /** 终态最大悬挑 / 跨空 */
  finalMaxCantileverM: number;
  finalMaxSpanM: number;
  /** 每周体积序列（图表用） */
  weeklyVolume: number[];
}

export interface SimResult {
  algoVersion: string;
  seed: number;
  configHash: string;
  resultHash: string;
  elapsedMs: number;
  days: DayMetric[];
  weeks: WeekSnapshot[];
  events: CollapseEvent[];
  /** 终态四个平面（所有权转移给调用方 / postMessage transfer） */
  finalField: FieldArrays;
  summary: SimSummary;
}

/** 计算配置哈希（天气全量入哈希，用户微调序列也能被识别） */
export function configHashOf(cfg: Omit<SimConfig, 'onProgress'>): string {
  const canonical = JSON.stringify({
    v: ALGO_VERSION,
    seed: cfg.seed,
    days: cfg.days,
    collapse: cfg.collapse,
    material: cfg.material,
    weather: cfg.weather.map((d) => [d.day, d.dirDeg, d.speed, d.rainMm, d.tempC]),
  });
  return toHex8(hashString32(canonical));
}

function snapshotWeek(
  week: number,
  day: number,
  f: FieldArrays,
  metric: DayMetric,
): WeekSnapshot {
  const occ = f.occ.slice();
  const wear = f.wear.slice();
  const wet = f.wet.slice();
  let h = 2166136261 >>> 0;
  for (let i = 0; i < occ.length; i += 3) {
    h ^= occ[i];
    h = Math.imul(h, 16777619);
  }
  return { week, day, occ, wear, wet, checksum: h >>> 0, metric };
}

/**
 * 执行一次完整推演。输入 field 会被就地修改（Worker 中为克隆副本）。
 */
export function runSimulation(input: FieldArrays, cfg: SimConfig): SimResult {
  const tStart = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const { seed, material: mat } = cfg;
  const days = cfg.days ?? SIM_DAYS;
  const weather = cfg.weather;
  const configHash = configHashOf({ seed, days, weather, material: mat, collapse: cfg.collapse });

  // 工作平面（直接使用传入数组；调用方应传入副本）
  const occ = input.occ;
  const glue = input.glue;
  const wet = input.wet;
  const wear = input.wear;

  // 初始体积 + 以录入含水率初始化沙面含水状态（仅实心体素）
  let volume = 0;
  const initWetByte = Math.round(Math.min(1, mat.moisturePct / 12) * 255);
  for (let i = 0; i < CELLS; i++) {
    if (occ[i] === 1) {
      volume++;
      if (wet[i] === 0) wet[i] = initWetByte;
    }
  }
  const initialVolume = volume;

  const dayMetrics: DayMetric[] = [];
  const events: CollapseEvent[] = [];
  const weeks: WeekSnapshot[] = [];
  let erodedTotal = 0;
  let collapsedTotal = 0;
  let maxSpeedSeen = 0;
  let totalRain = 0;

  // 第 0 周（初始外形）
  {
    const m0: DayMetric = {
      day: 0, dirDeg: weather[0]?.dirDeg ?? 0, speed: weather[0]?.speed ?? 0,
      rainMm: 0, volume, eroded: 0, collapsed: 0,
      maxCantileverM: 0, maxSpanM: 0, avgWet: initWetByte / 255,
    };
    weeks.push(snapshotWeek(0, 0, { occ, glue, wet, wear }, m0));
  }

  const reportProgress = (pct: number, msg: string) => cfg.onProgress?.(pct, msg);

  for (let d = 0; d < days; d++) {
    const w = weather[d] ?? { day: d, dirDeg: 0, speed: 0, rainMm: 0, tempC: 25 };
    if (w.speed > maxSpeedSeen) maxSpeedSeen = w.speed;
    totalRain += w.rainMm;
    const wind = windVector(w.dirDeg);

    // 当日含水动态参数（风越大蒸发越快）
    const evapByte = 6 + w.speed * 2.2 + Math.max(0, w.tempC - 20) * 0.35;
    const rainWetByte = w.rainMm * 7;

    let erodedDay = 0;
    let wetSum = 0;
    let wetN = 0;

    // ---- 主热循环：单遍扫描内网格，x 向索引连续 ----
    // vid(0,y,z) = 1 + SX*(y+1) + Z_OFF*(z+1)
    for (let z = 0; z < N; z++) {
      const zBase = 1 + Z_OFF * (z + 1);
      for (let y = 0; y < N; y++) {
        let i = zBase + SX * (y + 1);
        for (let x = 0; x < N; x++, i++) {
          if (occ[i] !== 1) continue;

          const px = occ[i + 1] === 1;
          const mx = occ[i - 1] === 1;
          const py = occ[i + SX] === 1;
          const my = occ[i - SX] === 1;
          const pz = occ[i + Z_OFF] === 1;
          const mz = occ[i - Z_OFF] === 1;
          const surface = !(px && mx && py && my && pz && mz);
          if (!surface) continue;

          // 含水：风蒸发 + 降雨增湿
          let wb = wet[i];
          wb = Math.max(0, wb - evapByte);
          if (rainWetByte > 0) wb = Math.min(255, wb + rainWetByte);
          wet[i] = wb;
          wetSum += wb;
          wetN++;

          // 迎风暴露度（六个暴露面法线与风向点积 + 顶面剪切）
          let expo = 0;
          if (!px) expo += Math.max(0, wind.x);
          if (!mx) expo += Math.max(0, -wind.x);
          if (!pz) expo += Math.max(0, wind.z);
          if (!mz) expo += Math.max(0, -wind.z);
          if (!py) expo += 0.35;

          // ---- 风蚀判定（确定性哈希） ----
          const uTh = thresholdWind(mat, wb, glue[i], wear[i]);
          if (w.speed > uTh) {
            const ex = w.speed - uTh;
            const exposureWeight = 0.35 + 0.65 * Math.min(1, expo);
            let pWind = 0.035 * Math.pow(ex, 1.15) * exposureWeight;
            if (pWind > 0.65) pWind = 0.65;
            const r = hash01(seed, d, i, 1);
            if (r < pWind) {
              occ[i] = 0;
              erodedDay++;
              volume--;
              continue;
            }
            // 幸存迎风面风化累积（颜色老化 + 后续略变弱）
            const addWear = 3 + Math.min(12, Math.round(ex * 2));
            const nw = wear[i] + addWear;
            wear[i] = nw > 255 ? 255 : nw;
          }

          // ---- 雨水溅蚀 / 径流（顶面为主，胶层抑制；降雨以增湿变色为主） ----
          if (w.rainMm > 0 && !py) {
            const glueProtect = 1 - (glue[i] / 255) * 0.85;
            const pRain = Math.min(0.18, (w.rainMm / 60) * 0.05) * glueProtect;
            if (hash01(seed, d, i, 2) < pRain) {
              occ[i] = 0;
              erodedDay++;
              volume--;
              continue;
            }
          }
        }
      }
    }
    erodedTotal += erodedDay;

    // ---- 结构坍塌判据（每日，复用稳定性线扫描） ----
    let collapsedDay = 0;
    let maxCant = 0;
    let maxSpan = 0;
    if (cfg.collapse) {
      const rep = analyzeStability({ occ, glue, wet }, mat, { light: true });
      maxCant = rep.maxCantileverM;
      maxSpan = rep.maxSpanM;
      const marked = new Uint8Array(CELLS);
      for (const seg of rep.riskySegments) {
        let cnt = 0;
        for (const idx of seg.indices) {
          if (occ[idx] === 1 && marked[idx] === 0) {
            marked[idx] = 1;
            cnt++;
          }
        }
        if (cnt > 0) {
          events.push({
            day: d + 1,
            kind: seg.kind === 'span' ? 'span' : 'cantilever',
            axis: seg.axis,
            lengthM: seg.lengthM,
            removedVoxels: cnt,
            x: seg.tip.x,
            y: seg.tip.y,
            z: seg.tip.z,
          });
        }
      }
      for (let i = 0; i < CELLS; i++) {
        if (marked[i] === 1 && occ[i] === 1) {
          occ[i] = 0;
          collapsedDay++;
          volume--;
        }
      }
      collapsedTotal += collapsedDay;
    }

    const metric: DayMetric = {
      day: d + 1,
      dirDeg: w.dirDeg,
      speed: w.speed,
      rainMm: w.rainMm,
      volume,
      eroded: erodedDay,
      collapsed: collapsedDay,
      maxCantileverM: maxCant,
      maxSpanM: maxSpan,
      avgWet: wetN > 0 ? wetSum / wetN / 255 : 0,
    };
    dayMetrics.push(metric);

    // 每周快照（第 7,14,...,56 天）+ 第 60 天终态
    const dayNo = d + 1;
    if (dayNo % 7 === 0 && dayNo <= 56) {
      weeks.push(snapshotWeek(dayNo / 7, dayNo, { occ, glue, wet, wear }, metric));
      reportProgress((dayNo / days) * 0.92, `已完成第 ${dayNo}/${days} 天，本周外形已记录`);
    } else if (dayNo === days) {
      weeks.push(snapshotWeek(weeks.length, dayNo, { occ, glue, wet, wear }, metric));
      reportProgress(0.98, '正在生成终态与校验和');
    } else if (d % 5 === 0) {
      reportProgress((d / days) * 0.9, `推演中：第 ${dayNo}/${days} 天`);
    }
  }

  // ---- 终态结构复核 ----
  const finalRep = analyzeStability({ occ, glue, wet }, mat, { light: true });
  const weeklyVolume = weeks.map((s) => s.metric.volume);

  const summary: SimSummary = {
    initialVolume,
    finalVolume: volume,
    volumeLossPct: Math.round(((initialVolume - volume) / initialVolume) * 1000) / 10,
    erodedTotal,
    collapsedTotal,
    collapseEvents: events.length,
    maxSpeed: Math.round(maxSpeedSeen * 10) / 10,
    totalRain: Math.round(totalRain * 10) / 10,
    finalMaxCantileverM: finalRep.maxCantileverM,
    finalMaxSpanM: finalRep.maxSpanM,
    weeklyVolume,
  };

  // ---- 结果校验和（确定性覆盖全部输出） ----
  const metricCanon = dayMetrics
    .map((m) => `${m.day}:${m.volume}:${m.eroded}:${m.collapsed}:${m.maxCantileverM}`)
    .join('|');
  const eventCanon = events
    .map((e) => `${e.day}${e.kind}${e.axis}${e.lengthM.toFixed(3)}${e.removedVoxels}`)
    .join('|');
  const weekHashes = weeks.map((s) => `${s.week}:${s.checksum}`).join('|');
  const resultHash = toHex8(
    fnvChain([configHash, metricCanon, eventCanon, weekHashes, String(volume), String(erodedTotal), String(collapsedTotal)]),
  );

  const elapsedMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - tStart);
  reportProgress(1, '推演完成');

  return {
    algoVersion: ALGO_VERSION,
    seed,
    configHash,
    resultHash,
    elapsedMs,
    days: dayMetrics,
    weeks,
    events,
    finalField: { occ, glue, wet, wear },
    summary,
  };
}

/**
 * 复现校验：用同一配置在两份独立副本上各跑一遍，比较 resultHash。
 * 供 Worker verify 任务与 bench 使用。
 */
export function runTwiceForVerify(
  source: FieldArrays,
  cfg: SimConfig,
): { a: SimResult; b: SimResult; reproducible: boolean } {
  const copyA: FieldArrays = {
    occ: source.occ.slice(), glue: source.glue.slice(), wet: source.wet.slice(), wear: source.wear.slice(),
  };
  const copyB: FieldArrays = {
    occ: source.occ.slice(), glue: source.glue.slice(), wet: source.wet.slice(), wear: source.wear.slice(),
  };
  const a = runSimulation(copyA, { ...cfg, onProgress: undefined });
  const b = runSimulation(copyB, { ...cfg, onProgress: undefined });
  return { a, b, reproducible: a.resultHash === b.resultHash && a.summary.finalVolume === b.summary.finalVolume };
}
