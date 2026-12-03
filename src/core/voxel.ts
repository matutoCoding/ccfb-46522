// 体素网格：存储布局、索引、笔刷、射线拾取、统计。
// 布局：idx = x + nx * (z + nz * y)，y 为竖直方向。
import type { GridDim, VoxelPos } from './types';

export const idxOf = (g: GridDim, x: number, y: number, z: number): number =>
  x + g.nx * (z + g.nz * y);

export const inBounds = (g: GridDim, x: number, y: number, z: number): boolean =>
  x >= 0 && y >= 0 && z >= 0 && x < g.nx && y < g.ny && z < g.nz;

export function totalCells(g: GridDim): number {
  return g.nx * g.ny * g.nz;
}

/** 体素坐标 -> 世界坐标（米，网格中心在原点，底面 y=0）。返回体素中心。 */
export function voxelCenterWorld(g: GridDim, x: number, y: number, z: number): [number, number, number] {
  return [
    (x + 0.5) * g.vs - (g.nx * g.vs) / 2,
    (y + 0.5) * g.vs,
    (z + 0.5) * g.vs - (g.nz * g.vs) / 2,
  ];
}

/** 世界坐标 -> 体素浮点坐标（约定：体素索引 i 的单元区间为 f∈[i,i+1]，f=floor 即索引） */
export function worldToVoxelFloat(g: GridDim, wx: number, wy: number, wz: number): [number, number, number] {
  return [
    wx / g.vs + g.nx / 2,
    wy / g.vs,
    wz / g.vs + g.nz / 2,
  ];
}

export function countOccupied(vox: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < vox.length; i++) if (vox[i]) n++;
  return n;
}

/** 世界 AABB（米） */
export function worldBounds(g: GridDim): { min: [number, number, number]; max: [number, number, number] } {
  return {
    min: [-g.nx * g.vs / 2, 0, -g.nz * g.vs / 2],
    max: [g.nx * g.vs / 2, g.ny * g.vs, g.nz * g.vs / 2],
  };
}

export interface BrushResult {
  changed: number;
  min: VoxelPos;
  max: VoxelPos;
}

function brushBounds(g: GridDim, cx: number, cy: number, cz: number, r: number) {
  const ri = Math.ceil(r);
  const x0 = Math.max(0, Math.floor(cx - ri));
  const x1 = Math.min(g.nx - 1, Math.ceil(cx + ri));
  const y0 = Math.max(0, Math.floor(cy - ri));
  const y1 = Math.min(g.ny - 1, Math.ceil(cy + ri));
  const z0 = Math.max(0, Math.floor(cz - ri));
  const z1 = Math.min(g.nz - 1, Math.ceil(cz + ri));
  return { x0, x1, y0, y1, z0, z1 };
}

/** 球形体素笔刷：value=1 添加沙，value=0 挖除。r 为体素半径（浮点）。 */
export function paintSphere(
  vox: Uint8Array,
  g: GridDim,
  cx: number, cy: number, cz: number,
  r: number,
  value: 0 | 1,
  onChanged?: (index: number, oldValue: number, newValue: number) => void,
): BrushResult {
  const b = brushBounds(g, cx, cy, cz, r);
  const r2 = r * r;
  let changed = 0;
  let mn: VoxelPos = { x: g.nx, y: g.ny, z: g.nz };
  let mx: VoxelPos = { x: -1, y: -1, z: -1 };
  for (let y = b.y0; y <= b.y1; y++) {
    const dy = y - cy;
    for (let z = b.z0; z <= b.z1; z++) {
      const dz = z - cz;
      const rowBase = g.nx * (z + g.nz * y);
      for (let x = b.x0; x <= b.x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy + dz * dz > r2) continue;
        const i = rowBase + x;
        if (vox[i] !== value) {
          const old = vox[i];
          vox[i] = value;
          onChanged?.(i, old, value);
          changed++;
          if (x < mn.x) mn.x = x; if (y < mn.y) mn.y = y; if (z < mn.z) mn.z = z;
          if (x > mx.x) mx.x = x; if (y > mx.y) mx.y = y; if (z > mx.z) mx.z = z;
        }
      }
    }
  }
  if (changed === 0) {
    // 仍返回笔刷范围供 chunk 重绘
    mn = { x: b.x0, y: b.y0, z: b.z0 };
    mx = { x: b.x1, y: b.y1, z: b.z1 };
  }
  return { changed, min: mn, max: mx };
}

/** 喷胶笔刷：在球内把 glue 场设为 strength（0..255），取 max 累积 */
export function paintGlue(
  glue: Uint8Array,
  g: GridDim,
  cx: number, cy: number, cz: number,
  r: number,
  strength: number,
  onChanged?: (index: number, oldValue: number, newValue: number) => void,
): BrushResult {
  const b = brushBounds(g, cx, cy, cz, r);
  const r2 = r * r;
  const s = Math.max(1, Math.min(255, Math.round(strength * 255)));
  let changed = 0;
  let mn: VoxelPos = { x: g.nx, y: g.ny, z: g.nz };
  let mx: VoxelPos = { x: -1, y: -1, z: -1 };
  for (let y = b.y0; y <= b.y1; y++) {
    const dy = y - cy;
    for (let z = b.z0; z <= b.z1; z++) {
      const dz = z - cz;
      const rowBase = g.nx * (z + g.nz * y);
      for (let x = b.x0; x <= b.x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy + dz * dz > r2) continue;
        const i = rowBase + x;
        const target = Math.min(255, s);
        if (glue[i] < target) {
          // 边缘衰减
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz) / r;
          const v = Math.round(target * (1 - 0.35 * d * d));
          if (glue[i] < v) {
            const old = glue[i];
            glue[i] = v;
            onChanged?.(i, old, v);
            changed++;
            if (x < mn.x) mn.x = x; if (y < mn.y) mn.y = y; if (z < mn.z) mn.z = z;
            if (x > mx.x) mx.x = x; if (y > mx.y) mx.y = y; if (z > mx.z) mx.z = z;
          }
        }
      }
    }
  }
  if (changed === 0) {
    mn = { x: b.x0, y: b.y0, z: b.z0 };
    mx = { x: b.x1, y: b.y1, z: b.z1 };
  }
  return { changed, min: mn, max: mx };
}

export interface RayHit {
  /** 命中的体素坐标 */
  voxel: VoxelPos;
  /** 命中面的法线（指向射线来源） */
  normal: [number, number, number];
  /** 交点世界坐标 */
  point: [number, number, number];
  distance: number;
}

/**
 * Amanatides–Woo 体素 DDA 射线拾取（先与网格世界 AABB 做 slab 裁剪，
 * 因此相机位于网格外时也能正确命中）。origin/dir 为世界坐标，dir 需归一化。
 * 仅命中 occupied 体素；返回命中体素、朝向来源的面法线、交点与距原点距离。
 */
export function raycastVoxel(
  vox: Uint8Array,
  g: GridDim,
  origin: [number, number, number],
  dir: [number, number, number],
  maxDist = 200,
): RayHit | null {
  // ---- 1) 射线与网格世界 AABB 的 slab 求交 ----
  const hx = (g.nx * g.vs) / 2;
  const hz = (g.nz * g.vs) / 2;
  const boxMin: [number, number, number] = [-hx, 0, -hz];
  const boxMax: [number, number, number] = [hx, g.ny * g.vs, hz];
  let tEnter = 0;
  let tExit = maxDist;
  for (let a = 0; a < 3; a++) {
    const o = origin[a], d = dir[a], lo = boxMin[a], hi = boxMax[a];
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return null;
    } else {
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tEnter) tEnter = t1;
      if (t2 < tExit) tExit = t2;
      if (tEnter > tExit) return null;
    }
  }
  if (tExit < 0 || tEnter > maxDist) return null;
  const t0 = Math.max(0, tEnter);
  const ox = origin[0] + dir[0] * t0;
  const oy = origin[1] + dir[1] * t0;
  const oz = origin[2] + dir[2] * t0;

  // ---- 2) 裁剪起点转体素浮点坐标（cell i 区间 f∈[i,i+1]，索引=floor(f)）----
  const [fx, fy, fz] = worldToVoxelFloat(g, ox, oy, oz);
  let x = Math.max(0, Math.min(g.nx - 1, Math.floor(fx)));
  let y = Math.max(0, Math.min(g.ny - 1, Math.floor(fy)));
  let z = Math.max(0, Math.min(g.nz - 1, Math.floor(fz)));

  // f 空间方向 df = dir/vs；DDA 参数 t 的单位即“自裁剪点起的世界米数”
  const dvx = dir[0] / g.vs;
  const dvy = dir[1] / g.vs;
  const dvz = dir[2] / g.vs;
  const stepX = dvx > 0 ? 1 : dvx < 0 ? -1 : 0;
  const stepY = dvy > 0 ? 1 : dvy < 0 ? -1 : 0;
  const stepZ = dvz > 0 ? 1 : dvz < 0 ? -1 : 0;
  const tDeltaX = dvx !== 0 ? Math.abs(1 / dvx) : Infinity;
  const tDeltaY = dvy !== 0 ? Math.abs(1 / dvy) : Infinity;
  const tDeltaZ = dvz !== 0 ? Math.abs(1 / dvz) : Infinity;
  let tMaxX = dvx > 0 ? (x + 1 - fx) / dvx : dvx < 0 ? (x - fx) / dvx : Infinity;
  let tMaxY = dvy > 0 ? (y + 1 - fy) / dvy : dvy < 0 ? (y - fy) / dvy : Infinity;
  let tMaxZ = dvz > 0 ? (z + 1 - fz) / dvz : dvz < 0 ? (z - fz) / dvz : Infinity;

  let nx = 0, ny = 0, nz = 0;
  let tCross = 0;

  const makeHit = (): RayHit | null => {
    if (!inBounds(g, x, y, z) || !vox[idxOf(g, x, y, z)]) return null;
    const totalDist = t0 + tCross;
    return {
      voxel: { x, y, z },
      normal: [nx, ny, nz],
      point: [origin[0] + dir[0] * totalDist, origin[1] + dir[1] * totalDist, origin[2] + dir[2] * totalDist],
      distance: totalDist,
    };
  };

  // 裁剪起点所在格（边界进入时即为第一格）
  const first = makeHit();
  if (first) return first;

  let guard = 0;
  while (guard++ < 8192) {
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      x += stepX; tCross = tMaxX; tMaxX += tDeltaX;
      nx = -stepX; ny = 0; nz = 0;
    } else if (tMaxY < tMaxZ) {
      y += stepY; tCross = tMaxY; tMaxY += tDeltaY;
      nx = 0; ny = -stepY; nz = 0;
    } else {
      z += stepZ; tCross = tMaxZ; tMaxZ += tDeltaZ;
      nx = 0; ny = 0; nz = -stepZ;
    }
    if (t0 + tCross > maxDist) return null;
    if (!inBounds(g, x, y, z)) return null; // 已穿出网格远侧
    const hit = makeHit();
    if (hit) return hit;
  }
  return null;
}

/** 计算被改动区域涉及的 chunk 范围（CHUNK 与 mesher 保持一致） */
export const CHUNK = 24;

export function chunkRangeAround(g: GridDim, min: VoxelPos, max: VoxelPos): {
  cx0: number; cy0: number; cz0: number; cx1: number; cy1: number; cz1: number;
} {
  return {
    cx0: Math.floor(min.x / CHUNK),
    cy0: Math.floor(min.y / CHUNK),
    cz0: Math.floor(min.z / CHUNK),
    cx1: Math.floor(max.x / CHUNK),
    cy1: Math.floor(max.y / CHUNK),
    cz1: Math.floor(max.z / CHUNK),
  };
}

export function chunkCount(g: GridDim): { cx: number; cy: number; cz: number; total: number } {
  const cx = Math.ceil(g.nx / CHUNK);
  const cy = Math.ceil(g.ny / CHUNK);
  const cz = Math.ceil(g.nz / CHUNK);
  return { cx, cy, cz, total: cx * cy * cz };
}
