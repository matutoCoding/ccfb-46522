/**
 * OBJ 导入解析 + 三角形体素化 + 体素场导出 OBJ。
 *
 * 导入流程（在 Worker 中执行）：
 *  解析 v/f（支持 v/vt/vn、负索引、多边形三角扇）-> 包围盒归一化到
 *  128³ 网格（底边落地、x/z 居中）-> 逐三角形对其 AABB 内体素中心做
 *  点-三角形距离判定（阈值约 0.9 体素）得到表面壳 -> 从网格外圈洪水填充
 *  外部空白，未被到达的内部空白补为实心，得到可用于结构 / 风蚀计算的实体场。
 */
import { GRID_N as N, CELLS, vid, VOXEL_SIZE } from './grid';
import type { FieldArrays } from './types';

export interface ParsedObj {
  vertices: Array<[number, number, number]>;
  faces: Array<[number, number, number]>; // 0 基顶点索引
}

/** 解析 OBJ 文本（仅需顶点与面） */
export function parseObj(text: string): ParsedObj {
  const vertices: Array<[number, number, number]> = [];
  const faces: Array<[number, number, number]> = [];
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === 'v' && parts.length >= 4) {
      vertices.push([parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3])]);
    } else if (parts[0] === 'f' && parts.length >= 4) {
      const idx: number[] = [];
      for (let k = 1; k < parts.length; k++) {
        const token = parts[k].split('/')[0];
        let vi = parseInt(token, 10);
        if (Number.isNaN(vi)) continue;
        if (vi < 0) vi = vertices.length + vi; // OBJ 负索引
        else vi = vi - 1;
        if (vi >= 0 && vi < vertices.length) idx.push(vi);
      }
      // 多边形三角扇
      for (let k = 1; k + 1 < idx.length; k++) {
        faces.push([idx[0], idx[k], idx[k + 1]]);
      }
    }
  }
  return { vertices, faces };
}

function sub(a: number[], b: number[]): number[] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: number[], b: number[]): number[] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function len2(a: number[]): number {
  return dot(a, a);
}

/** 点到三角形的最近距离平方（Real-Time Collision Detection 算法） */
function pointTriDist2(p: number[], a: number[], b: number[], c: number[]): number {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return len2(ap);
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return len2(bp);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const q = [a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]];
    return len2(sub(p, q));
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return len2(cp);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const q = [a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]];
    return len2(sub(p, q));
  }
  const va = vb - vc;
  if (va <= 0 && (d4 - d2) >= 0 && (d5 - d3) >= 0) {
    const denom = 1 / (d4 - d2 + d5 - d3);
    const w = (d4 - d2) * denom;
    const q = [b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])];
    return len2(sub(p, q));
  }
  const n = cross(ab, ac);
  const nlen2 = len2(n);
  if (nlen2 === 0) return Math.min(len2(ap), len2(bp), len2(cp));
  const dist = dot(sub(p, a), n) / Math.sqrt(nlen2);
  return dist * dist;
}

export interface VoxelizeResult extends FieldArrays {
  triangles: number;
  voxels: number;
}

/** 将 OBJ 文本体素化到标准网格 */
export function voxelizeObjText(text: string): VoxelizeResult {
  const parsed = parseObj(text);
  if (parsed.vertices.length === 0 || parsed.faces.length === 0) {
    throw new Error('OBJ 中没有可用的顶点或面（请确认是三角网格 OBJ）');
  }

  // 包围盒
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of parsed.vertices) {
    if (v[0] < minX) minX = v[0]; if (v[0] > maxX) maxX = v[0];
    if (v[1] < minY) minY = v[1]; if (v[1] > maxY) maxY = v[1];
    if (v[2] < minZ) minZ = v[2]; if (v[2] > maxZ) maxZ = v[2];
  }
  const sx = Math.max(1e-6, maxX - minX);
  const sy = Math.max(1e-6, maxY - minY);
  const sz = Math.max(1e-6, maxZ - minZ);
  const maxDim = Math.max(sx, sy, sz);
  const target = N * 0.84; // 留边
  const scale = target / maxDim;
  const wVox = sx * scale, hVox = sy * scale, dVox = sz * scale;
  const offX = (N - wVox) / 2;
  const offZ = (N - dVox) / 2;
  const offY = 1.5; // 落地留 1 层

  // 顶点 -> 浮点体素坐标
  const pv = parsed.vertices.map((v): [number, number, number] => [
    (v[0] - minX) * scale + offX,
    (v[1] - minY) * scale + offY,
    (v[2] - minZ) * scale + offZ,
  ]);

  const occ = new Uint8Array(CELLS);
  const MARK_DIST2 = 0.95 * 0.95; // 体素中心到三角面 < ~0.95 体素即标记

  for (const f of parsed.faces) {
    const A = pv[f[0]], B = pv[f[1]], C = pv[f[2]];
    const minVX = Math.floor(Math.min(A[0], B[0], C[0]) - 1);
    const maxVX = Math.ceil(Math.max(A[0], B[0], C[0]) + 1);
    const minVY = Math.floor(Math.min(A[1], B[1], C[1]) - 1);
    const maxVY = Math.ceil(Math.max(A[1], B[1], C[1]) + 1);
    const minVZ = Math.floor(Math.min(A[2], B[2], C[2]) - 1);
    const maxVZ = Math.ceil(Math.max(A[2], B[2], C[2]) + 1);
    const x0 = Math.max(0, minVX), x1 = Math.min(N - 1, maxVX);
    const y0 = Math.max(0, minVY), y1 = Math.min(N - 1, maxVY);
    const z0 = Math.max(0, minVZ), z1 = Math.min(N - 1, maxVZ);
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const p = [x + 0.5, y + 0.5, z + 0.5];
          if (pointTriDist2(p, A, B, C) <= MARK_DIST2) {
            occ[vid(x, y, z)] = 1;
          }
        }
      }
    }
  }

  // 洪水填充外部空白 -> 内部补实
  const visited = new Uint8Array(CELLS);
  const queue = new Int32Array(CELLS);
  let qh = 0, qt = 0;
  const seed = 0; // 填充网格角点，位于外圈空白连通壳
  if (occ[seed] === 0) {
    visited[seed] = 1;
    queue[qt++] = seed;
  }
  while (qh < qt) {
    const i = queue[qh++];
    // 六邻接（填充布局，边界下标通过 visited/occ 判定；外圈不会越界因为 i 始终在数组内）
    const neigh = [i - 1, i + 1, i - 130, i + 130, i - 16900, i + 16900];
    for (let k = 0; k < 6; k++) {
      const j = neigh[k];
      if (j < 0 || j >= CELLS || visited[j]) continue;
      // 防止 x 方向跨行星行：i±1 在填充布局中同行，安全；
      // y/z 步长固定，且我们只从外圈空白壳扩散，跨边界的 ±1 可能在
      // 数组两端环绕？不会：i 范围 0..CELLS-1，i-1 在 i=0 时为 -1 已拦截；
      // i+1 在末元素时 == CELLS 已拦截。
      if (occ[j] !== 0) continue;
      visited[j] = 1;
      queue[qt++] = j;
    }
  }
  let voxels = 0;
  for (let i = 0; i < CELLS; i++) {
    if (occ[i] === 1) voxels++;
    else if (!visited[i]) {
      occ[i] = 1; // 封闭内部
      voxels++;
    }
  }

  return {
    occ,
    glue: new Uint8Array(CELLS),
    wet: new Uint8Array(CELLS),
    wear: new Uint8Array(CELLS),
    triangles: parsed.faces.length,
    voxels,
  };
}

/** 体素场 -> OBJ 文本（仅导出暴露面，世界坐标米） */
export function fieldToObj(field: FieldArrays, name: string = 'sand-sculpture'): string {
  const occ = field.occ;
  const out: string[] = [`# ${name} — exported from 沙铸 Sand Studio`, `o ${name}`, ''];
  let vCount = 0;
  const faceDefs: Array<{
    off: number; n: [number, number, number];
    corners: Array<[number, number, number]>;
  }> = [
    { off: 1, n: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
    { off: -1, n: [-1, 0, 0], corners: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]] },
    { off: 130, n: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
    { off: -130, n: [0, -1, 0], corners: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]] },
    { off: 16900, n: [0, 0, 1], corners: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]] },
    { off: -16900, n: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
  ];
  // 步长常量与 grid 保持一致（避免循环依赖带来的初始化问题）
  const YOFF = 130;
  const ZOFF = 16900;
  void YOFF; void ZOFF;

  const indexOfVertex = new Map<string, number>();
  const verts: string[] = [];
  const faces: string[] = [];
  const worldCorner = (x: number, y: number, z: number, c: [number, number, number]): [number, number, number] => [
    (x - N / 2 + c[0]) * VOXEL_SIZE,
    (y + c[1]) * VOXEL_SIZE,
    (z - N / 2 + c[2]) * VOXEL_SIZE,
  ];
  const getV = (p: [number, number, number]): number => {
    const key = `${p[0].toFixed(4)},${p[1].toFixed(4)},${p[2].toFixed(4)}`;
    let id = indexOfVertex.get(key);
    if (id === undefined) {
      id = vCount++;
      indexOfVertex.set(key, id);
      verts.push(`v ${p[0].toFixed(4)} ${p[1].toFixed(4)} ${p[2].toFixed(4)}`);
    }
    return id + 1; // OBJ 1 基
  };

  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = vid(x, y, z);
        if (occ[i] !== 1) continue;
        for (const fd of faceDefs) {
          const ni = i + fd.off;
          if (ni < 0 || ni >= CELLS || occ[ni] === 1) continue;
          const ids = fd.corners.map((c) => getV(worldCorner(x, y, z, c)));
          faces.push(`f ${ids[0]} ${ids[1]} ${ids[2]}`);
          faces.push(`f ${ids[0]} ${ids[2]} ${ids[3]}`);
        }
      }
    }
  }
  out.push(...verts, '', ...faces, '');
  return out.join('\n');
}
