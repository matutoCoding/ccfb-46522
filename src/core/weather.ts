// 60 天（两个月）风向风速 / 降雨序列的确定性生成与预设。
import type { WeatherDay, WeatherSequence } from './types';
import { Rng } from './rng';

/**
 * 生成一条 60 天序列。
 * 模型：季节性主导风（海风，约东南-南）+ 每日扰动 + 3 次天气过程（含大风与降雨）。
 * 所有随机来自种子，保证同一序列永远生成同一份数据。
 */
export function generateWeather(seed: number, opts?: {
  stormy?: boolean;
  monsoonDir?: number;
  baseSpeed?: number;
}): WeatherSequence {
  const rng = new Rng(seed);
  const stormy = opts?.stormy ?? true;
  const monsoonDir = opts?.monsoonDir ?? 135; // 东南风为主（沿海沙雕节常见向海迎风面）
  const baseSpeed = opts?.baseSpeed ?? 6.5;

  // 三次过程的时间窗（第 ~10-14 天、~28-33 天、~46-51 天）
  const storms = stormy
    ? [
        { start: rng.int(8, 12), len: rng.int(3, 5), peak: rng.range(15, 19), rain: rng.range(28, 55) },
        { start: rng.int(26, 31), len: rng.int(4, 6), peak: rng.range(17, 22), rain: rng.range(45, 90) },
        { start: rng.int(44, 49), len: rng.int(3, 5), peak: rng.range(14, 18), rain: rng.range(20, 45) },
      ]
    : [
        { start: rng.int(20, 30), len: 2, peak: rng.range(9, 12), rain: rng.range(8, 20) },
      ];

  const days: WeatherDay[] = [];
  // 风向缓慢摆动的随机游走状态
  let dirWalk = 0;
  for (let d = 0; d < 60; d++) {
    dirWalk = dirWalk * 0.82 + rng.gauss(0, 26);
    let dir = monsoonDir + dirWalk + rng.gauss(0, 12);
    dir = ((dir % 360) + 360) % 360;

    let speed = baseSpeed + rng.gauss(0, 1.6);
    let gust = speed * rng.range(1.25, 1.55);
    let rain = 0;
    let temp = 26 + Math.sin((d / 60) * Math.PI) * 3 + rng.gauss(0, 1.2);

    // 午后对流阵雨（日常小雨）
    if (rng.next() < 0.16) {
      rain += rng.range(1.5, 9);
    }

    for (const s of storms) {
      const off = d - s.start;
      if (off >= 0 && off < s.len) {
        // 过程强度按三角形/钟形分布
        const t = off / (s.len - 1);
        const profile = Math.sin(Math.PI * Math.min(1, Math.max(0, t)));
        speed += (s.peak - baseSpeed) * profile * rng.range(0.85, 1.1);
        gust = Math.max(gust, speed * rng.range(1.3, 1.6));
        rain += s.rain * profile * rng.range(0.7, 1.2);
        // 风暴期间风向偏转、阵风更强
        dir = (dir + rng.gauss(0, 35) + (t < 0.5 ? -25 : 25) + 360) % 360;
        temp -= profile * rng.range(2, 5);
      }
    }

    speed = Math.max(0.6, speed);
    gust = Math.max(speed * 1.05, gust);
    rain = Math.max(0, rain);
    days.push({
      day: d,
      dir: Math.round(dir * 10) / 10,
      speed: Math.round(speed * 10) / 10,
      gust: Math.round(gust * 10) / 10,
      rain: Math.round(rain * 10) / 10,
      temp: Math.round(temp * 10) / 10,
    });
  }

  return {
    id: `wx-${seed}`,
    name: stormy ? '沿海夏季序列（含3次大风过程）' : '平稳夏季序列（弱风少雨）',
    seed,
    days,
    builtin: true,
    note: stormy
      ? '60天：主导东南海风 5-9 m/s，第10/29/47天前后有 15-22 m/s 大风与降雨过程，用于复现去年三座作品倒塌工况。'
      : '60天：风速 3-11 m/s，仅一次中等降雨，作为对照序列。',
  };
}

/** 内置天气序列库（固定种子 => 永远一致） */
export function builtinWeatherSequences(): WeatherSequence[] {
  return [
    generateWeather(20260715, { stormy: true, monsoonDir: 135, baseSpeed: 6.8 }),
    generateWeather(20260801, { stormy: false, monsoonDir: 160, baseSpeed: 5.2 }),
    generateWeather(777, { stormy: true, monsoonDir: 90, baseSpeed: 8.2 }),
  ];
}

/** 风向角度 -> 单位向量（世界坐标：x 东，z 南；气象风向为来向） */
export function windVector(dirDegFrom: number): [number, number] {
  const rad = (dirDegFrom * Math.PI) / 180;
  // 风“来”的方向向量（指向来风处）；风对表面的作用取风吹去方向 = -from
  // 北=0 -> 来向 (0,-1)（z 负为北）；东=90 -> 来向 (1,0)
  const fromX = Math.sin(rad);
  const fromZ = -Math.cos(rad);
  return [fromX, fromZ];
}

export function summarizeWeather(seq: WeatherSequence): {
  avgSpeed: number;
  maxGust: number;
  totalRain: number;
  stormDays: number;
  dominantDir: number;
} {
  let s = 0, g = 0, r = 0, storm = 0;
  const dirBin = new Array(16).fill(0);
  for (const d of seq.days) {
    s += d.speed;
    g = Math.max(g, d.gust);
    r += d.rain;
    if (d.gust >= 14) storm++;
    const bin = Math.round(d.dir / 22.5) % 16;
    dirBin[bin] += d.speed;
  }
  let best = 0;
  for (let i = 1; i < 16; i++) if (dirBin[i] > dirBin[best]) best = i;
  return {
    avgSpeed: Math.round((s / seq.days.length) * 10) / 10,
    maxGust: Math.round(g * 10) / 10,
    totalRain: Math.round(r * 10) / 10,
    stormDays: storm,
    dominantDir: best * 22.5,
  };
}
