/**
 * 编辑器笔刷操作（纯核心，直接读写 VoxelField 的 typed arrays）。
 * 所有笔刷返回需要重建的分块键（含跨块邻接块，保证面剔除正确）。
 */
import { VoxelField } from './VoxelField';
import { GRID_N as N, CHUNK_SIZE as CS, CHUNK_COUNT_PER_AXIS as C, vid } from './grid';

export type BrushTool = 'orbit' | 'add' | 'remove' | 'glue' | 'unglue' | 'smooth';

export interface BrushResult {
  keys: number[];
  count: number;
}

function chunkKeyOf(x: number, y: number, z: number): number {
  const cx = Math.max(0, Math.min(C - 1, Math.floor(x / CS)));
  const cy = Math.max(0, Math.min(C - 1, Math.floor(y / CS)));
  const cz = Math.max(0, Math.min(C - 1, Math.floor(z / CS)));
  return cx + C * (cy + C * cz);
}

/** 收集某坐标周围 3×3×3 分块键（编辑影响跨块面剔除） */
function affectedKeys(x: number, y: number, z: number, set: Set<number>): void {
  const cx = Math.floor(x / CS), cy = Math.floor(y / CS), cz = Math.floor(z / CS);
  for (let dz = -1; dz <= 1; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const ax = cx + dx, ay = cy + dy, az = cz + dz;
        if (ax < 0 || ay < 0 || az < 0 || ax >= C || ay >= C || az >= C) continue;
        set.add(ax + C * (ay + C * az));
      }
}

/**
 * 在以 (hx,hy,hz) 为中心、半径 radius（体素）的球内应用笔刷。
 * strength 0..1（主要影响喷胶累积强度）。
 */
export function applyBrush(
  f: VoxelField,
  hx: number, hy: number, hz: number,
  radius: number,
  tool: BrushTool,
  strength: number = 1,
): BrushResult {
  const r = Math.max(0.6, radius);
  const ri = Math.ceil(r);
  const keys = new Set<number>();
  let count = 0;
  const occ = f.occ;
  const glue = f.glue;

  const x0 = Math.max(0, Math.floor(hx - ri));
  const x1 = Math.min(N - 1, Math.ceil(hx + ri));
  const y0 = Math.max(0, Math.floor(hy - ri));
  const y1 = Math.min(N - 1, Math.ceil(hy + ri));
  const z0 = Math.max(0, Math.floor(hz - ri));
  const z1 = Math.min(N - 1, Math.ceil(hz + ri));
  const r2 = r * r;

  if (tool === 'smooth') {
    // 两遍：先收集形态学调整，再统一写入，避免顺序偏差
    const changes: Array<[number, number]> = [];
    for (let y = y0; y <= y1; y++)
      for (let z = z0; z <= z1; z++)
        for (let x = x0; x <= x1; x++) {
          const d2 = (x - hx) ** 2 + (y - hy) ** 2 + (z - hz) ** 2;
          if (d2 > r2) continue;
          const i = vid(x, y, z);
          let n6 = 0;
          if (occ[i - 1] === 1) n6++;
          if (occ[i + 1] === 1) n6++;
          if (occ[i - 130] === 1) n6++;
          if (occ[i + 130] === 1) n6++;
          if (occ[i - 16900] === 1) n6++;
          if (occ[i + 16900] === 1) n6++;
          if (occ[i] === 1 && n6 <= 1) changes.push([i, 0]);
          else if (occ[i] === 0 && n6 >= 5) changes.push([i, 1]);
        }
    for (const [i, v] of changes) {
      occ[i] = v;
      count++;
      const c = decode(i);
      affectedKeys(c.x, c.y, c.z, keys);
    }
    f.lastEditCount = count;
    return { keys: [...keys], count };
  }

  for (let y = y0; y <= y1; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const d2 = (x - hx) ** 2 + (y - hy) ** 2 + (z - hz) ** 2;
        if (d2 > r2) continue;
        const i = vid(x, y, z);
        let changed = false;
        if (tool === 'add') {
          if (occ[i] !== 1) { occ[i] = 1; changed = true; }
        } else if (tool === 'remove') {
          if (occ[i] === 1) { occ[i] = 0; changed = true; }
        } else if (tool === 'glue') {
          const fo = 1 - Math.sqrt(d2) / r;
          const add = Math.round(235 * strength * Math.max(0.25, fo));
          const nv = Math.min(255, glue[i] + add);
          if (nv !== glue[i]) { glue[i] = nv; changed = true; }
        } else if (tool === 'unglue') {
          const fo = 1 - Math.sqrt(d2) / r;
          const sub = Math.round(255 * strength * (0.35 + 0.65 * fo));
          const nv = Math.max(0, glue[i] - sub);
          if (nv !== glue[i]) { glue[i] = nv; changed = true; }
        }
        if (changed) {
          count++;
          affectedKeys(x, y, z, keys);
        }
      }
    }
  }
  f.lastEditCount = count;
  return { keys: [...keys], count };
}

function decode(i: number): { x: number; y: number; z: number } {
  const Z_OFF = 16900, SX = 130;
  const iz = Math.floor(i / Z_OFF);
  const rem = i - iz * Z_OFF;
  const iy = Math.floor(rem / SX);
  const ix = rem - iy * SX;
  return { x: ix - 1, y: iy - 1, z: iz - 1 };
}

export const TOOL_META: Array<{ id: BrushTool; label: string; icon: string; hint: string; color: number }> = [
  { id: 'orbit', label: '视角', icon: '🧭', hint: '左键旋转 / 右键旋转 / 滚轮缩放', color: 0xffffff },
  { id: 'add', label: '堆沙雕刻', icon: '➕', hint: '左键拖拽添加体素；右键旋转视角', color: 0xf2c14e },
  { id: 'remove', label: '削切', icon: '⛏️', hint: '左键拖拽移除体素（雕刻细节 / 开门洞）', color: 0xff5a4d },
  { id: 'smooth', label: '平滑', icon: '〰️', hint: '轻度形态学平滑，柔化锯齿', color: 0xffd60a },
  { id: 'glue', label: '喷胶刷选', icon: '🎨', hint: '在需要加固的表面拖拽刷选胶层（蓝色显示）', color: 0x3b82f6 },
  { id: 'unglue', label: '清除胶层', icon: '🧽', hint: '擦除已刷胶区域', color: 0x9aa4b2 },
];
