/**
 * 天气序列生成器（确定性）。
 *
 * 两个月 = 60 天。内置 4 套自造序列：
 *  - coastal-breeze  滨海常态：主导海风 + 日间波动，偶有阵雨
 *  - storm-pass      寒潮大风过程：第 18~24 天、第 41~47 天两次大风过程
 *  - rain-season     连阴雨：多次降雨，雨后高湿
 *  - extreme-typhoon 台风边缘：第 33~36 天极端风速 + 暴雨（压力测试）
 *
 * 所有序列由 (preset, seed) 经 mulberry32 确定性生成，
 * 同一种子永远得到同一份序列；也支持用户在界面上微调后直接传入。
 */
import type { WeatherDay } from './types';
import { mulberry32 } from './rng';

export const SIM_DAYS = 60;
export const SNAPSHOT_WEEKS = 9; // 第 0、7、...、56 天，共 9 个周外形快照

export interface WeatherPreset {
  id: string;
  name: string;
  description: string;
  defaultSeed: number;
}

export const WEATHER_PRESETS: WeatherPreset[] = [
  { id: 'coastal-breeze', name: '滨海常态风', description: '主导海风 3~7 m/s，午后增强，偶有小阵雨', defaultSeed: 20260501 },
  { id: 'storm-pass', name: '两次大风过程', description: '第 3、6 周各一次 12~16 m/s 大风，伴随降水', defaultSeed: 20260601 },
  { id: 'rain-season', name: '连阴雨过程', description: '多次降雨 5~22 mm，沙面持续高湿', defaultSeed: 20260615 },
  { id: 'extreme-typhoon', name: '台风边缘压力测试', description: '第 5 周 22~28 m/s 狂风 + 40~70 mm 暴雨', defaultSeed: 20260701 },
];

/** 风向角归一化到 [0,360) */
function normDir(d: number): number {
  let v = d % 360;
  if (v < 0) v += 360;
  return v;
}

/** 生成 60 天天气序列 */
export function generateWeather(presetId: string, seed?: number, days: number = SIM_DAYS): WeatherDay[] {
  const preset = WEATHER_PRESETS.find((p) => p.id === presetId) ?? WEATHER_PRESETS[0];
  const rnd = mulberry32(seed ?? preset.defaultSeed);
  const out: WeatherDay[] = [];

  // 主导风向：滨海场景以向岸风为主（约定 0°=+Z 朝相机/岸侧），加缓慢摆动
  const baseDir = 18 + rnd() * 24; // 18~42°
  let dirDrift = 0;

  for (let d = 0; d < days; d++) {
    dirDrift += (rnd() - 0.5) * 14;
    dirDrift = Math.max(-40, Math.min(40, dirDrift));

    let dir = baseDir + dirDrift + (rnd() - 0.5) * 22;
    let speed = 3.2 + rnd() * 3.4; // 常态 3.2~6.6
    let rain = 0;
    let temp = 24 + Math.sin((d / days) * Math.PI * 2) * 3 + (rnd() - 0.5) * 2;

    const week = Math.floor(d / 7);

    if (preset.id === 'coastal-breeze') {
      // 午后海风增强（用天内相位近似：按日周期给一个平缓的周内波动）
      speed += Math.max(0, Math.sin((d % 7) / 7 * Math.PI)) * 2.2;
      // 约每 9~12 天一场小阵雨
      if (d % 11 === 5 || d % 13 === 9) rain = 1.5 + rnd() * 5;
    }

    if (preset.id === 'storm-pass') {
      // 两次大风过程：第 18-24 天（第 3 周）与第 41-47 天（第 6 周）
      const storm1 = d >= 18 && d <= 24;
      const storm2 = d >= 41 && d <= 47;
      if (storm1 || storm2) {
        const t = (d - (storm1 ? 18 : 41)) / 6; // 0..1
        const envelope = Math.sin(Math.min(1, Math.max(0, t)) * Math.PI); // 中间强
        speed = 8 + envelope * (8 + rnd() * 4); // 峰值 16~20 m/s
        dir = 200 + rnd() * 60; // 阵风风向偏转
        rain = envelope * (4 + rnd() * 14);
        if (d === (storm1 ? 21 : 44)) rain = 18 + rnd() * 8; // 过程中心大雨
      } else if (d % 10 === 3) {
        rain = 2 + rnd() * 6;
      }
    }

    if (preset.id === 'rain-season') {
      // 连阴雨：每 3~4 天一次雨，雨量波动
      if (d % 3 === 1 || d % 4 === 2) {
        rain = 4 + rnd() * 18;
        speed = 3 + rnd() * 4;
        dir = 120 + rnd() * 80;
      }
      // 两次较强降雨过程
      if (d === 12 || d === 13 || d === 33 || d === 34) rain = 20 + rnd() * 12;
    }

    if (preset.id === 'extreme-typhoon') {
      // 第 33-36 天台风边缘，34/35 为巅峰
      if (d >= 33 && d <= 36) {
        const peak = d === 34 || d === 35;
        speed = peak ? 24 + rnd() * 6 : 14 + rnd() * 6;
        rain = peak ? 45 + rnd() * 28 : 18 + rnd() * 16;
        dir = 250 + rnd() * 50;
      } else {
        // 台风前外围阵雨
        if (d >= 28 && d <= 32) rain = 3 + rnd() * 10;
        if (d % 8 === 4) rain = 1 + rnd() * 4;
      }
    }

    out.push({
      day: d,
      dirDeg: Math.round(normDir(dir) * 10) / 10,
      speed: Math.round(speed * 10) / 10,
      rainMm: Math.round(rain * 10) / 10,
      tempC: Math.round(temp * 10) / 10,
    });
    void week;
  }
  return out;
}

/** 序列统计摘要（界面卡片 / 报告用） */
export function weatherSummary(w: WeatherDay[]): {
  maxSpeed: number;
  avgSpeed: number;
  totalRain: number;
  stormDays: number;
  rainyDays: number;
  dominantDir: number;
} {
  let maxSpeed = 0, sumSpeed = 0, totalRain = 0, stormDays = 0, rainyDays = 0;
  // 风向矢量合成求主导方向
  let sx = 0, sz = 0;
  for (const d of w) {
    if (d.speed > maxSpeed) maxSpeed = d.speed;
    sumSpeed += d.speed;
    totalRain += d.rainMm;
    if (d.speed >= 12) stormDays++;
    if (d.rainMm > 0.5) rainyDays++;
    const r = (d.dirDeg * Math.PI) / 180;
    sx += Math.sin(r) * d.speed;
    sz += Math.cos(r) * d.speed;
  }
  let dominantDir = (Math.atan2(sx, sz) * 180) / Math.PI;
  if (dominantDir < 0) dominantDir += 360;
  return {
    maxSpeed: Math.round(maxSpeed * 10) / 10,
    avgSpeed: Math.round((sumSpeed / w.length) * 10) / 10,
    totalRain: Math.round(totalRain * 10) / 10,
    stormDays,
    rainyDays,
    dominantDir: Math.round(dominantDir),
  };
}

/** 风向角 -> 单位矢量（与 grid 坐标一致：x=sin, z=cos） */
export function windVector(dirDeg: number): { x: number; z: number } {
  const r = (dirDeg * Math.PI) / 180;
  return { x: Math.sin(r), z: Math.cos(r) };
}
