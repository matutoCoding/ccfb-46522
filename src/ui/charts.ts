/**
 * 纯 SVG 图表：60 天天气序列图、推演指标折线图、评分仪表。
 * 不引入图表库，保证构建轻量与离线可用。
 */
import { svg, h } from './dom';
import type { WeatherDay } from '../core/types';

/**
 * 天气序列图：风速柱（主坐标 0~30 m/s）+ 降雨柱（次坐标 0~80mm，青色）
 * + 风向小箭头；点击某一天回调。
 */
export function weatherChart(
  weather: WeatherDay[],
  selectedDay: number | null,
  onSelect?: (day: number) => void,
): HTMLElement {
  const W = 920, H = 220;
  const padL = 38, padR = 38, padT = 14, padB = 26;
  const iw = W - padL - padR;
  const ih = H - padT - padB;
  const maxSpeed = 30;
  const maxRain = 80;
  const n = weather.length;
  const bw = iw / n;

  const root = h('div', { class: 'chart-wrap' });
  const svgEl = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', preserveAspectRatio: 'none' });

  // 网格 + 左轴（风速）
  for (let v = 0; v <= 30; v += 10) {
    const y = padT + ih - (v / maxSpeed) * ih;
    svgEl.appendChild(svg('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: '#e3e7ee', 'stroke-width': 1 }));
    svgEl.appendChild(svg('text', { x: padL - 6, y: y + 3, 'text-anchor': 'end', 'font-size': 10, fill: '#8a93a3' }, String(v)));
  }
  // 右轴（降雨）
  for (let v = 0; v <= 80; v += 20) {
    const y = padT + ih - (v / maxRain) * ih;
    svgEl.appendChild(svg('text', { x: W - padR + 6, y: y + 3, 'text-anchor': 'start', 'font-size': 10, fill: '#3b9ec4' }, String(v)));
  }
  svgEl.appendChild(svg('text', { x: 12, y: padT + 6, 'font-size': 10, fill: '#5b6577' }, 'm/s'));
  svgEl.appendChild(svg('text', { x: W - 30, y: padT + 6, 'font-size': 10, fill: '#3b9ec4' }, 'mm'));

  // 周分隔线
  for (let wk = 0; wk <= 8; wk++) {
    const x = padL + wk * 7 * bw;
    svgEl.appendChild(svg('line', { x1: x, y1: padT, x2: x, y2: padT + ih, stroke: '#d4dae5', 'stroke-dasharray': '3 3' }));
    svgEl.appendChild(svg('text', { x: x + 2, y: H - 8, 'font-size': 10, fill: '#8a93a3' }, `W${wk}`));
  }

  weather.forEach((d) => {
    const x = padL + d.day * bw;
    // 降雨柱（底层）
    if (d.rainMm > 0) {
      const rh = (d.rainMm / maxRain) * ih;
      svgEl.appendChild(svg('rect', {
        x: x + bw * 0.18, y: padT + ih - rh, width: Math.max(1.5, bw * 0.64), height: rh,
        fill: '#7cc7e6', opacity: 0.75, rx: 1,
      }));
    }
    // 风速柱
    const sh = (Math.min(d.speed, maxSpeed) / maxSpeed) * ih;
    const storm = d.speed >= 12;
    const bar = svg('rect', {
      x: x + bw * 0.12, y: padT + ih - sh, width: Math.max(1.6, bw * 0.76), height: Math.max(1, sh),
      fill: storm ? '#e8552f' : '#4f7cff', rx: 1, class: 'weather-bar',
    });
    bar.style.cursor = 'pointer';
    bar.addEventListener('click', () => onSelect?.(d.day));
    bar.appendChild(svg('title', {}, `第${d.day + 1}天 风向${d.dirDeg}° 风速${d.speed}m/s 降雨${d.rainMm}mm`));
    svgEl.appendChild(bar);

    // 风向箭头（每 3 天）
    if (d.day % 3 === 0) {
      const ax = x + bw / 2;
      const ay = padT + 8;
      const r = (d.dirDeg * Math.PI) / 180;
      const vx = Math.sin(r), vz = Math.cos(r);
      // 2D 投影：x 用世界 x，屏幕 y 用世界 z 的近似（z 向下为正）
      const ex = ax + vx * 7;
      const ey = ay + vz * 6;
      svgEl.appendChild(svg('line', { x1: ax, y1: ay, x2: ex, y2: ey, stroke: '#33415c', 'stroke-width': 1.4 }));
      svgEl.appendChild(svg('circle', { cx: ex, cy: ey, r: 1.6, fill: '#33415c' }));
    }

    if (selectedDay === d.day) {
      svgEl.appendChild(svg('rect', {
        x: x - 1, y: padT - 2, width: bw + 2, height: ih + 4,
        fill: 'none', stroke: '#111827', 'stroke-width': 1.6, rx: 2,
      }));
    }
  });

  root.appendChild(svgEl);
  const legend = h('div', { class: 'chart-legend' },
    h('span', { class: 'legend-item' }, h('i', { class: 'dot', style: 'background:#4f7cff' }), '风速'),
    h('span', { class: 'legend-item' }, h('i', { class: 'dot', style: 'background:#e8552f' }), '大风 ≥12m/s'),
    h('span', { class: 'legend-item' }, h('i', { class: 'dot', style: 'background:#7cc7e6' }), '降雨'),
    h('span', { class: 'legend-item' }, h('i', { class: 'arrow-legend' }), '风向（箭头为风吹去方向）'),
  );
  root.appendChild(legend);
  return root;
}

export interface LineSeries {
  label: string;
  color: string;
  points: Array<[number, number]>; // x, y
  area?: boolean;
}

/** 多序列折线图（自动归一化到给定 yMax） */
export function lineChart(series: LineSeries[], opts: { width?: number; height?: number; yMax?: number; yMin?: number; xLabel?: (x: number) => string; yLabel?: (y: number) => string } = {}): HTMLElement {
  const W = opts.width ?? 760;
  const H = opts.height ?? 240;
  const padL = 52, padR = 16, padT = 16, padB = 30;
  const iw = W - padL - padR, ih = H - padT - padB;
  const allX = series.flatMap((s) => s.points.map((p) => p[0]));
  const allY = series.flatMap((s) => s.points.map((p) => p[1]));
  const xMin = Math.min(...allX), xMax = Math.max(...allX);
  const yMax = opts.yMax ?? Math.max(...allY) * 1.08;
  const yMin = opts.yMin ?? 0;
  const X = (x: number) => padL + ((x - xMin) / Math.max(1e-9, xMax - xMin)) * iw;
  const Y = (y: number) => padT + ih - ((y - yMin) / Math.max(1e-9, yMax - yMin)) * ih;

  const root = h('div', { class: 'chart-wrap' });
  const svgEl = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg' });
  for (let g = 0; g <= 4; g++) {
    const yv = yMin + ((yMax - yMin) * g) / 4;
    const y = Y(yv);
    svgEl.appendChild(svg('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: '#e3e7ee' }));
    svgEl.appendChild(svg('text', { x: padL - 7, y: y + 3, 'text-anchor': 'end', 'font-size': 10, fill: '#8a93a3' }, opts.yLabel ? opts.yLabel(yv) : yv.toFixed(0)));
  }
  // x 轴刻度（最多 8 个）
  const ticks = Math.min(8, Math.max(2, xMax - xMin + 1));
  for (let i = 0; i <= ticks; i++) {
    const xv = xMin + ((xMax - xMin) * i) / ticks;
    const x = X(xv);
    svgEl.appendChild(svg('text', { x, y: H - 8, 'text-anchor': 'middle', 'font-size': 10, fill: '#8a93a3' }, opts.xLabel ? opts.xLabel(xv) : String(Math.round(xv))));
  }

  for (const s of series) {
    if (s.area) {
      const areaPath = `M ${X(s.points[0][0])} ${Y(yMin)} ` +
        s.points.map((p) => `L ${X(p[0])} ${Y(p[1])}`).join(' ') +
        ` L ${X(s.points[s.points.length - 1][0])} ${Y(yMin)} Z`;
      svgEl.appendChild(svg('path', { d: areaPath, fill: s.color, opacity: 0.12 }));
    }
    const path = `M ${s.points.map((p) => `${X(p[0])} ${Y(p[1])}`).join(' L ')}`;
    svgEl.appendChild(svg('path', { d: path, fill: 'none', stroke: s.color, 'stroke-width': 2.2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    for (const p of s.points) {
      svgEl.appendChild(svg('circle', { cx: X(p[0]), cy: Y(p[1]), r: 2.6, fill: '#fff', stroke: s.color, 'stroke-width': 1.6 }));
    }
  }
  root.appendChild(svgEl);
  if (series.length > 1) {
    root.appendChild(h('div', { class: 'chart-legend' },
      ...series.map((s) => h('span', { class: 'legend-item' }, h('i', { class: 'dot', style: `background:${s.color}` }), s.label)),
    ));
  }
  return root;
}

/** 环形评分仪表（SVG） */
export function scoreGauge(score: number, label: string): HTMLElement {
  const W = 180, H = 120;
  const cx = 90, cy = 96, r = 70;
  const pct = Math.max(0, Math.min(100, score)) / 100;
  const angle = Math.PI * (1 - pct); // 从左到右半圆
  const color = score >= 80 ? '#22a06b' : score >= 60 ? '#e8a13a' : '#e8552f';
  const arc = (a0: number, a1: number, rad: number): string => {
    // 上半圆：t=0 在左端点 (cx-r, cy)，t=1 在右端点 (cx+r, cy)，途经顶部
    const x0 = cx - rad * Math.cos(Math.PI * a0);
    const y0 = cy - rad * Math.sin(Math.PI * a0);
    const x1 = cx - rad * Math.cos(Math.PI * a1);
    const y1 = cy - rad * Math.sin(Math.PI * a1);
    // 始终为 <=180° 的上半弧：large-arc=0，sweep=0（屏幕坐标系下经顶部）
    return `M ${x0} ${y0} A ${rad} ${rad} 0 0 0 ${x1} ${y1}`;
  };
  const root = h('div', { class: 'gauge-wrap' });
  const el = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'gauge-svg' });
  el.appendChild(svg('path', { d: arc(0, 1, r), fill: 'none', stroke: '#e6e9f0', 'stroke-width': 12, 'stroke-linecap': 'round' }));
  el.appendChild(svg('path', { d: arc(0, pct, r), fill: 'none', stroke: color, 'stroke-width': 12, 'stroke-linecap': 'round' }));
  el.appendChild(svg('text', { x: cx, y: cy - 14, 'text-anchor': 'middle', 'font-size': 34, 'font-weight': 700, fill: '#1f2733' }, String(Math.round(score))));
  el.appendChild(svg('text', { x: cx, y: cy + 6, 'text-anchor': 'middle', 'font-size': 12, fill: '#8a93a3' }, label));
  root.appendChild(el);
  return root;
}
