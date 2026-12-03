// 轻量 Canvas 图表：60 天气象序列（风速/阵风/降雨）与推演趋势（周损失 + 稳定分）。
import type { WeatherDay, ErosionFrame, DailyStat } from '../core/types';

function setupCanvas(canvas: HTMLCanvasElement, h = 240): { ctx: CanvasRenderingContext2D; w: number; h: number } {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 600;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

const FONT = '12px "Segoe UI", "Microsoft YaHei", sans-serif';

export function drawWeatherChart(canvas: HTMLCanvasElement, days: WeatherDay[], hoverDay = -1): void {
  const { ctx, w, h } = setupCanvas(canvas, 250);
  const padL = 42, padR = 42, padT = 16, padB = 26;
  const pw = w - padL - padR, ph = h - padT - padB;
  const maxWind = 26, maxRain = 100;
  const X = (d: number) => padL + (d / 59) * pw;
  const YW = (v: number) => padT + ph - (Math.min(v, maxWind) / maxWind) * ph;
  const YR = (v: number) => padT + ph - (Math.min(v, maxRain) / maxRain) * ph;

  ctx.clearRect(0, 0, w, h);
  // 网格与左轴（风速）
  ctx.font = FONT;
  ctx.textBaseline = 'middle';
  for (let v = 0; v <= 25; v += 5) {
    const y = YW(v);
    ctx.strokeStyle = 'rgba(30,50,80,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillStyle = '#5b6b82'; ctx.textAlign = 'right';
    ctx.fillText(`${v}`, padL - 6, y);
  }
  // 右轴（降雨）
  ctx.fillStyle = '#3d7dd8'; ctx.textAlign = 'left';
  for (let v = 0; v <= 100; v += 25) ctx.fillText(`${v}`, w - padR + 6, YR(v));
  // x 轴日
  ctx.fillStyle = '#5b6b82'; ctx.textAlign = 'center';
  for (const d of [0, 14, 29, 44, 59]) ctx.fillText(`D${d + 1}`, X(d), h - 10);

  // 降雨柱
  for (const d of days) {
    if (d.rain <= 0.2) continue;
    const bw = Math.max(2, pw / 60 * 0.55);
    const y = YR(d.rain);
    ctx.fillStyle = 'rgba(61,125,216,0.35)';
    ctx.fillRect(X(d.day) - bw / 2, y, bw, padT + ph - y);
  }
  // 阵风线（浅）
  ctx.strokeStyle = 'rgba(230,140,40,0.55)'; ctx.lineWidth = 1.2;
  ctx.beginPath();
  days.forEach((d, i) => { const x = X(d.day), y = YW(d.gust); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
  // 风速线
  ctx.strokeStyle = '#1f6fd0'; ctx.lineWidth = 2;
  ctx.beginPath();
  days.forEach((d, i) => { const x = X(d.day), y = YW(d.speed); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
  // 起动阈值线（约 5 m/s）
  ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(200,60,60,0.7)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(padL, YW(5)); ctx.lineTo(w - padR, YW(5)); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(200,60,60,0.85)'; ctx.textAlign = 'left';
  ctx.fillText('起动风速 ~5m/s', padL + 6, YW(5) - 8);

  // 图例
  const legends: Array<[string, string]> = [['平均风速', '#1f6fd0'], ['阵风', 'rgba(230,140,40,0.8)'], ['降雨', 'rgba(61,125,216,0.5)']];
  let lx = padL + 8;
  ctx.textAlign = 'left';
  for (const [label, color] of legends) {
    ctx.fillStyle = color; ctx.fillRect(lx, padT - 10, 14, 4);
    ctx.fillStyle = '#33415c'; ctx.fillText(label, lx + 18, padT - 8);
    lx += 78;
  }

  // hover
  if (hoverDay >= 0 && days[hoverDay]) {
    const d = days[hoverDay];
    const x = X(d.day);
    ctx.strokeStyle = 'rgba(20,30,50,0.35)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
    ctx.fillStyle = '#1f2a44';
    ctx.beginPath(); ctx.arc(x, YW(d.speed), 3.5, 0, Math.PI * 2); ctx.fill();
    const tip = `第${d.day + 1}天  风${d.dir.toFixed(0)}°  ${d.speed}m/s(阵${d.gust})  雨${d.rain}mm`;
    ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif';
    const tw = ctx.measureText(tip).width + 16;
    let tx = x + 10;
    if (tx + tw > w - padR) tx = x - tw - 10;
    const ty = padT + 6;
    ctx.fillStyle = 'rgba(20,28,48,0.92)';
    roundRect(ctx, tx, ty, tw, 24, 6); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(tip, tx + 8, ty + 12);
  }
}

export function drawErosionTrend(canvas: HTMLCanvasElement, daily: DailyStat[], frames: ErosionFrame[]): void {
  const { ctx, w, h } = setupCanvas(canvas, 260);
  const padL = 48, padR = 48, padT = 18, padB = 30;
  const pw = w - padL - padR, ph = h - padT - padB;
  const totalDays = daily.length || 60;
  const X = (day: number) => padL + (day / (totalDays - 1)) * pw;

  // 周损失柱（按 7 天聚合）
  const weeks: Array<{ label: string; loss: number }> = [];
  for (let s = 0; s < totalDays; s += 7) {
    let loss = 0;
    for (let d = s; d < Math.min(totalDays, s + 7); d++) loss += daily[d].removed + daily[d].collapsed;
    weeks.push({ label: `W${Math.floor(s / 7) + 1}`, loss });
  }
  const maxLoss = Math.max(1, ...weeks.map((x) => x.loss));
  const barW = Math.min(34, (pw / weeks.length) * 0.55);
  ctx.font = FONT;
  ctx.textBaseline = 'middle';
  for (let i = 0; i < weeks.length; i++) {
    const cx = padL + ((i + 0.5) / weeks.length) * pw;
    const bh = (weeks[i].loss / maxLoss) * ph * 0.82;
    const y = padT + ph - bh;
    const grad = ctx.createLinearGradient(0, y, 0, padT + ph);
    grad.addColorStop(0, '#e0533d'); grad.addColorStop(1, 'rgba(224,83,61,0.35)');
    ctx.fillStyle = grad;
    roundRect(ctx, cx - barW / 2, y, barW, bh, 3); ctx.fill();
    ctx.fillStyle = '#5b6b82'; ctx.textAlign = 'center';
    ctx.fillText(weeks[i].label, cx, h - 12);
    if (weeks[i].loss > 0) {
      ctx.fillStyle = '#b33524'; ctx.font = '11px sans-serif';
      ctx.fillText(`${weeks[i].loss}`, cx, y - 8);
      ctx.font = FONT;
    }
  }
  // 左轴标题
  ctx.fillStyle = '#8a4a3c'; ctx.textAlign = 'right'; ctx.font = '11px sans-serif';
  ctx.fillText('周损失体素', padL - 8, padT + 4);

  // 稳定评分折线（帧）
  const scoreY = (s: number) => padT + ph - (s / 100) * ph;
  ctx.strokeStyle = 'rgba(30,50,80,0.08)';
  for (const s of [0, 50, 100]) {
    const y = scoreY(s);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
  }
  ctx.fillStyle = '#2e7d4f'; ctx.textAlign = 'left';
  ctx.fillText('稳定评分', w - padR + 6, scoreY(100) + 4);
  ctx.fillText('0', w - padR + 6, scoreY(0));
  ctx.strokeStyle = '#2e9e63'; ctx.lineWidth = 2.4;
  ctx.beginPath();
  frames.forEach((f, i) => {
    const x = X(f.day); const y = scoreY(f.stabilityScore);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
  for (const f of frames) {
    const x = X(f.day), y = scoreY(f.stabilityScore);
    ctx.fillStyle = '#2e9e63';
    ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();
  }
  // 图例
  ctx.textAlign = 'left';
  ctx.fillStyle = '#e0533d'; ctx.fillRect(padL + 8, 6, 14, 5);
  ctx.fillStyle = '#33415c'; ctx.fillText('每周蚀去/坍塌体素', padL + 28, 9);
  ctx.fillStyle = '#2e9e63'; ctx.fillRect(padL + 170, 6, 14, 4);
  ctx.fillStyle = '#33415c'; ctx.fillText('当周稳定性评分', padL + 190, 9);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
