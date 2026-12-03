// 作品库缩略图：把体素降采样后用 2D Canvas 做等距（isometric）面绘制，
// 不占用 WebGL 上下文，可同时为多张卡片生成。
import type { WorkRecord } from '../core/types';

interface IsoFace {
  pts: Array<[number, number]>; // 单位等距坐标
  depth: number;
  color: string;
}

function hash01(x: number, y: number, z: number): number {
  let h = (x * 73856093 ^ y * 19349663 ^ z * 83492791) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function renderThumbnail(canvas: HTMLCanvasElement, work: WorkRecord): void {
  const W = canvas.width = 360;
  const H = canvas.height = 240;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);

  const g = work.grid;
  const k = Math.max(1, Math.floor(Math.max(g.nx, g.ny, g.nz) / 52));
  const cn = Math.ceil(g.nx / k), cy = Math.ceil(g.ny / k), cz = Math.ceil(g.nz / k);
  const coarse = new Uint8Array(cn * cy * cz);
  const coarseGlue = new Uint8Array(cn * cy * cz);
  for (let y = 0; y < cy; y++) {
    for (let z = 0; z < cz; z++) {
      for (let x = 0; x < cn; x++) {
        let occ = 0, gl = 0, cnt = 0;
        const x1 = Math.min(g.nx, (x + 1) * k), y1 = Math.min(g.ny, (y + 1) * k), z1 = Math.min(g.nz, (z + 1) * k);
        for (let yy = y * k; yy < y1; yy++) {
          for (let zz = z * k; zz < z1; zz++) {
            const base = g.nx * (zz + g.nz * yy);
            for (let xx = x * k; xx < x1; xx++) {
              const i = base + xx;
              if (work.vox[i]) { occ = 1; if (work.glue[i] > gl) gl = work.glue[i]; }
              cnt++;
            }
          }
        }
        const ci = x + cn * (z + cz * y);
        coarse[ci] = occ;
        coarseGlue[ci] = gl;
        void cnt;
      }
    }
  }

  const occupied = (x: number, y: number, z: number): boolean =>
    x >= 0 && y >= 0 && z >= 0 && x < cn && y < cy && z < cz && coarse[x + cn * (z + cz * y)] === 1;

  // 等距投影（单位坐标）：相机在 +x,+y,+z 一侧
  const iso = (x: number, y: number, z: number): [number, number] => [
    (x - z) * 0.866,
    (x + z) * 0.5 - y,
  ];

  const faces: IsoFace[] = [];
  const sand = [222, 190, 138];
  const glueC = [150, 108, 58];

  const pushFace = (
    corners: Array<[number, number, number]>, normal: 'top' | 'x' | 'z',
    x: number, y: number, z: number,
  ) => {
    const pts = corners.map(([cx, cyy, cz]) => iso(cx, cyy, cz));
    const hv = hash01(x, y, z);
    const grain = 0.92 + hv * 0.16;
    const gl = coarseGlue[x + cn * (z + cz * y)] / 255;
    let shade = normal === 'top' ? 1.08 : normal === 'x' ? 0.86 : 0.7;
    let r = sand[0] * grain * shade, gg = sand[1] * grain * shade, b = sand[2] * grain * shade;
    if (gl > 0.05) {
      const m = Math.min(0.8, gl * 0.8);
      r = r * (1 - m) + glueC[0] * m; gg = gg * (1 - m) + glueC[1] * m; b = b * (1 - m) + glueC[2] * m;
    }
    const depth = corners.reduce((s, c) => s + c[0] + c[1] + c[2], 0) / 4;
    faces.push({ pts, depth, color: `rgb(${Math.min(255, r | 0)},${Math.min(255, gg | 0)},${Math.min(255, b | 0)})` });
  };

  for (let y = 0; y < cy; y++) {
    for (let z = 0; z < cz; z++) {
      for (let x = 0; x < cn; x++) {
        if (!occupied(x, y, z)) continue;
        if (!occupied(x + 1, y, z)) {
          pushFace([[x + 1, y, z], [x + 1, y + 1, z], [x + 1, y + 1, z + 1], [x + 1, y, z + 1]], 'x', x, y, z);
        }
        if (!occupied(x, y, z + 1)) {
          pushFace([[x, y, z + 1], [x, y + 1, z + 1], [x + 1, y + 1, z + 1], [x + 1, y, z + 1]], 'z', x, y, z);
        }
        if (!occupied(x, y + 1, z)) {
          pushFace([[x, y + 1, z], [x, y + 1, z + 1], [x + 1, y + 1, z + 1], [x + 1, y + 1, z]], 'top', x, y, z);
        }
      }
    }
  }

  faces.sort((a, b) => a.depth - b.depth);

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const f of faces) for (const [px, py] of f.pts) {
    if (px < minX) minX = px; if (px > maxX) maxX = px;
    if (py < minY) minY = py; if (py > maxY) maxY = py;
  }
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  const scale = Math.min((W - 40) / bw, (H - 46) / bh);
  const ox = W / 2 - ((minX + maxX) / 2) * scale;
  const oy = H - 18 - maxY * scale;

  // 地面阴影
  ctx.fillStyle = 'rgba(120,95,50,0.18)';
  ctx.beginPath();
  ctx.ellipse(W / 2, H - 16, Math.min(W * 0.42, bw * scale * 0.55), 10, 0, 0, Math.PI * 2);
  ctx.fill();

  for (const f of faces) {
    ctx.beginPath();
    f.pts.forEach(([px, py], idx) => {
      const sx = px * scale + ox, sy = py * scale + oy;
      if (idx === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.fillStyle = f.color;
    ctx.fill();
    ctx.strokeStyle = 'rgba(90,70,40,0.18)';
    ctx.lineWidth = 0.6;
    ctx.stroke();
  }
}
