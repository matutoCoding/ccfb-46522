// 极简 OBJ 解析 + 三角面体素化（不依赖 three，可在 Worker/Node 复用）。
// 流程：解析 v/f（支持多边形扇化与负索引）-> 归一化缩放进目标网格 ->
//       按三角面法向主导轴做 2D 光栅化标记表面 -> 外部洪水填充把封闭网格内部填实。
import type { GridDim } from './types';

export interface ParsedObj {
  positions: number[]; // xyz 扁平
  triangles: number[]; // 每 3 个顶点索引
}

export function parseObj(text: string): ParsedObj {
  const positions: number[] = [];
  const triangles: number[] = [];
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === 'v' && parts.length >= 4) {
      positions.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    } else if (parts[0] === 'f' && parts.length >= 4) {
      const idxs: number[] = [];
      for (let k = 1; k < parts.length; k++) {
        const token = parts[k].split('/')[0];
        let vi = parseInt(token, 10);
        if (Number.isNaN(vi)) continue;
        if (vi < 0) vi = positions.length / 3 + vi; // 负索引相对当前顶点数
        idxs.push(vi - 1);
      }
      for (let k = 1; k + 1 < idxs.length; k++) {
        triangles.push(idxs[0], idxs[k], idxs[k + 1]);
      }
    }
  }
  return { positions, triangles };
}

interface V3 { x: number; y: number; z: number }

function sub(a: V3, b: V3): V3 { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function cross(a: V3, b: V3): V3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}

function pointInTri2D(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  const d1 = (px - by) * (ax - bx) - (bx - ax) * (py - by);
  const d2 = (px - cy) * (bx - cx) - (cx - bx) * (py - cy);
  const d3 = (px - ay) * (cx - ax) - (ax - cx) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * 把 OBJ 文本体素化进指定网格。
 * 模型按最大边缩放到网格可用尺度（默认 92%），xz 居中、底面落在 y=0。
 * 返回新的 Uint8Array（1=沙）。
 */
export function voxelizeObjText(text: string, g: GridDim, opts?: { fill?: boolean; fit?: number }): Uint8Array {
  const parsed = parseObj(text);
  return voxelizeParsed(parsed, g, opts);
}

export function voxelizeParsed(parsed: ParsedObj, g: GridDim, opts?: { fill?: boolean; fit?: number }): Uint8Array {
  const { positions, triangles } = parsed;
  const vox = new Uint8Array(g.nx * g.ny * g.nz);
  if (positions.length < 12 || triangles.length < 3) return vox;
  const fill = opts?.fill ?? true;
  const fitRatio = opts?.fit ?? 0.92;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const sx = maxX - minX || 1, sy = maxY - minY || 1, sz = maxZ - minZ || 1;
  const fitVox = Math.min(g.nx, g.ny, g.nz) * fitRatio;
  const sV = fitVox / Math.max(sx, sy, sz); // 体素单位 / 模型单位
  const usedX = sx * sV, usedY = sy * sV, usedZ = sz * sV;
  const offX = (g.nx - usedX) / 2;
  const offZ = (g.nz - usedZ) / 2;

  const toV = (vi: number): V3 => {
    const k = vi * 3;
    return {
      x: (positions[k] - minX) * sV + offX,
      y: (positions[k + 1] - minY) * sV,
      z: (positions[k + 2] - minZ) * sV + offZ,
    };
  };

  const setVox = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= g.nx || y >= g.ny || z >= g.nz) return;
    vox[x + g.nx * (z + g.nz * y)] = 1;
  };

  for (let t = 0; t < triangles.length; t += 3) {
    const A = toV(triangles[t]);
    const B = toV(triangles[t + 1]);
    const C = toV(triangles[t + 2]);
    const n = cross(sub(B, A), sub(C, A));
    // 主导法向轴作为光栅化纵深轴 w
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    let wAxis: 0 | 1 | 2 = 1;
    if (ax >= ay && ax >= az) wAxis = 0;
    else if (az >= ay) wAxis = 2;

    // 投影两轴
    const uAxis = (wAxis + 1) % 3;
    const vAxis = (wAxis + 2) % 3;
    const get = (p: V3, axis: number) => (axis === 0 ? p.x : axis === 1 ? p.y : p.z);
    const au = get(A, uAxis), av = get(A, vAxis), aw = get(A, wAxis);
    const bu = get(B, uAxis), bv = get(B, vAxis), bw = get(B, wAxis);
    const cu = get(C, uAxis), cv = get(C, vAxis), cw = get(C, wAxis);

    const uMin = Math.max(0, Math.floor(Math.min(au, bu, cu)));
    const uMax = Math.min((uAxis === 0 ? g.nx : uAxis === 1 ? g.ny : g.nz) - 1, Math.ceil(Math.max(au, bu, cu)));
    const vMin = Math.max(0, Math.floor(Math.min(av, bv, cv)));
    const vMax = Math.min((vAxis === 0 ? g.nx : vAxis === 1 ? g.ny : g.nz) - 1, Math.ceil(Math.max(av, bv, cv)));

    for (let iu = uMin; iu <= uMax; iu++) {
      const pu = iu + 0.5;
      for (let iv = vMin; iv <= vMax; iv++) {
        const pv = iv + 0.5;
        if (!pointInTri2D(pu, pv, au, av, bu, bv, cu, cv)) continue;
        // 重心插值求 w
        const denom = (bv - cv) * (au - cu) + (cu - bu) * (av - cv);
        if (Math.abs(denom) < 1e-9) continue;
        const l1 = ((bv - cv) * (pu - cu) + (cu - bu) * (pv - cv)) / denom;
        const l2 = ((cv - av) * (pu - cu) + (au - cu) * (pv - cv)) / denom;
        const l3 = 1 - l1 - l2;
        const w = l1 * aw + l2 * bw + l3 * cw;
        const kw = Math.floor(w);
        const coords = [0, 0, 0];
        coords[uAxis] = iu;
        coords[vAxis] = iv;
        coords[wAxis] = kw;
        setVox(coords[0], coords[1], coords[2]);
        // 保守补一个相邻层，防止斜面在层间留缝
        if (w - kw > 0.72) { coords[wAxis] = kw + 1; setVox(coords[0], coords[1], coords[2]); }
      }
    }
  }

  if (fill) solidifyByFlood(vox, g);
  return vox;
}

/** 从网格边界的空体素做洪水填充；未被到达的空体素视为内部并填实 */
export function solidifyByFlood(vox: Uint8Array, g: GridDim): void {
  const N = vox.length;
  const outside = new Uint8Array(N);
  const queue = new Int32Array(N);
  let qh = 0, qt = 0;
  const push = (i: number) => { if (!outside[i] && !vox[i]) { outside[i] = 1; queue[qt++] = i; } };
  const { nx, ny, nz } = g;
  for (let x = 0; x < nx; x++) { push(x); push(x + nx * (nz * (ny - 1))); }
  for (let z = 0; z < nz; z++) {
    push(nx * z); push(nx * (z + nz * (ny - 1)));
  }
  for (let y = 0; y < ny; y++) {
    push(nx * (nz * y)); push(nx - 1 + nx * (nz * y));
  }
  const yr = nx * nz;
  while (qh < qt) {
    const i = queue[qh++];
    const x = i % nx;
    const z = Math.floor(i / nx) % nz;
    const y = Math.floor(i / yr);
    if (x > 0) push(i - 1);
    if (x < nx - 1) push(i + 1);
    if (z > 0) push(i - nx);
    if (z < nz - 1) push(i + nx);
    if (y > 0) push(i - yr);
    if (y < ny - 1) push(i + yr);
  }
  for (let i = 0; i < N; i++) {
    if (!vox[i] && !outside[i]) vox[i] = 1;
  }
}
