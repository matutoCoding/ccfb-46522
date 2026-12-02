/**
 * VoxelField —— 体素场核心数据结构。
 *
 * 四个字节平面（occ / glue / wet / wear）均使用填充网格下标布局，
 * 容量 (N+2)^3 ≈ 219.7 万。所有热循环直接操作 Uint8Array，
 * 避免对象/GC 压力；编辑只标记受影响分块为脏，渲染层按块重建。
 */
import {
  CELLS,
  GRID_N,
  PAD,
  SX,
  SY,
  SZ,
  Z_OFF,
  vid,
  decodeVid,
  CHUNK_SIZE,
  CHUNK_COUNT_PER_AXIS,
} from './grid';
import type { FieldArrays } from './types';

export const OCC_EMPTY = 0;
export const OCC_SAND = 1;

export class VoxelField implements FieldArrays {
  occ: Uint8Array;
  glue: Uint8Array;
  wet: Uint8Array;
  wear: Uint8Array;

  /** 分块脏标记：chunkKey = cx + C*cy + C*C*cz；1 = 需要重建网格 */
  dirtyChunks: Uint8Array;

  /** 最近一次编辑涉及的体素计数（调试/状态栏用） */
  lastEditCount = 0;

  constructor() {
    this.occ = new Uint8Array(CELLS);
    this.glue = new Uint8Array(CELLS);
    this.wet = new Uint8Array(CELLS);
    this.wear = new Uint8Array(CELLS);
    this.dirtyChunks = new Uint8Array(CHUNK_COUNT_PER_AXIS ** 3);
  }

  static createEmpty(): VoxelField {
    return new VoxelField();
  }

  /** 从持久化/Worker 传回的平面构造（复用缓冲区，不拷贝） */
  static fromArrays(a: FieldArrays): VoxelField {
    const f = new VoxelField();
    f.occ = a.occ;
    f.glue = a.glue ?? new Uint8Array(CELLS);
    f.wet = a.wet ?? new Uint8Array(CELLS);
    f.wear = a.wear ?? new Uint8Array(CELLS);
    f.dirtyChunks.fill(1);
    return f;
  }

  /** 深拷贝（推演前备份/快照用） */
  clone(): VoxelField {
    const f = new VoxelField();
    f.occ = this.occ.slice();
    f.glue = this.glue.slice();
    f.wet = this.wet.slice();
    f.wear = this.wear.slice();
    f.dirtyChunks = this.dirtyChunks.slice();
    return f;
  }

  /** 序列化为可存入 IndexedDB 的纯对象（ArrayBuffer 会被结构化克隆） */
  toJSON(): FieldArrays {
    return {
      occ: this.occ,
      glue: this.glue,
      wet: this.wet,
      wear: this.wear,
    };
  }

  /** 释放 ArrayBuffer（页面卸载/替换时） */
  dispose(): void {
    this.occ = new Uint8Array(0);
    this.glue = new Uint8Array(0);
    this.wet = new Uint8Array(0);
    this.wear = new Uint8Array(0);
  }

  // ---- 基础访问（坐标为内网格 0..N-1） ----

  get(x: number, y: number, z: number): number {
    if (x < 0 || y < 0 || z < 0 || x >= GRID_N || y >= GRID_N || z >= GRID_N) return 0;
    return this.occ[vid(x, y, z)];
  }

  isSolidIdx(i: number): boolean {
    return this.occ[i] === OCC_SAND;
  }

  setSolid(x: number, y: number, z: number, v: boolean): void {
    if (x < 0 || y < 0 || z < 0 || x >= GRID_N || y >= GRID_N || z >= GRID_N) return;
    const i = vid(x, y, z);
    this.occ[i] = v ? OCC_SAND : OCC_EMPTY;
    this.markChunksAround(x, y, z);
  }

  /** 直接按下标写占据（算法内部热路径用，调用方负责脏标记） */
  setOccIdx(i: number, v: number): void {
    this.occ[i] = v;
  }

  /** 标记某体素所在分块及其邻块（面剔除跨块时邻块也可能变化） */
  markChunksAround(x: number, y: number, z: number): void {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cy = Math.floor(y / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const C = CHUNK_COUNT_PER_AXIS;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const ax = cx + dx;
          const ay = cy + dy;
          const az = cz + dz;
          if (ax < 0 || ay < 0 || az < 0 || ax >= C || ay >= C || az >= C) continue;
          this.dirtyChunks[ax + C * (ay + C * az)] = 1;
        }
      }
    }
  }

  markAllDirty(): void {
    this.dirtyChunks.fill(1);
  }

  /** 收集并清除脏块键列表 */
  consumeDirtyChunks(): number[] {
    const C = CHUNK_COUNT_PER_AXIS;
    const out: number[] = [];
    for (let k = 0; k < this.dirtyChunks.length; k++) {
      if (this.dirtyChunks[k]) {
        out.push(k);
        this.dirtyChunks[k] = 0;
      }
    }
    return out;
  }

  /** 脏块键 -> 块坐标 */
  static chunkCoords(key: number): { cx: number; cy: number; cz: number } {
    const C = CHUNK_COUNT_PER_AXIS;
    const cz = Math.floor(key / (C * C));
    const rem = key - cz * C * C;
    const cy = Math.floor(rem / C);
    const cx = rem - cy * C;
    return { cx, cy, cz };
  }

  /** 统计实心体素数 */
  countSolid(): number {
    let n = 0;
    const occ = this.occ;
    for (let i = 0; i < occ.length; i++) if (occ[i] === OCC_SAND) n++;
    return n;
  }

  /** 实心体素的包围盒（内网格坐标）；空场返回 null */
  bounds(): {
    minX: number; minY: number; minZ: number;
    maxX: number; maxY: number; maxZ: number;
    count: number;
  } | null {
    let minX = GRID_N, minY = GRID_N, minZ = GRID_N;
    let maxX = -1, maxY = -1, maxZ = -1;
    let count = 0;
    const occ = this.occ;
    for (let iz = 0; iz < SZ; iz++) {
      for (let iy = 0; iy < SY; iy++) {
        // 填充布局下标 = IX + SX*(IY + SY*IZ)；扫描整行 IX=0..SX-1
        const rowBase = SX * (iy + SY * iz);
        for (let ix = 0; ix < SX; ix++) {
          if (occ[rowBase + ix] === OCC_SAND) {
            const x = ix - PAD;
            const y = iy - PAD;
            const z = iz - PAD;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (z < minZ) minZ = z;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (z > maxZ) maxZ = z;
            count++;
          }
        }
      }
    }
    if (count === 0) return null;
    return { minX, minY, minZ, maxX, maxY, maxZ, count };
  }

  /** 计算场内容指纹（用于复现校验 / 快照对比） */
  fingerprint(): number {
    // 轻量 FNV：只混合 occ 平面即可代表外形；推演结果另有完整校验和
    let h = 2166136261 >>> 0;
    const occ = this.occ;
    for (let i = 0; i < occ.length; i += 7) {
      h ^= occ[i];
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
}

/** 供算法模块复用的下标解码重导出 */
export { decodeVid, Z_OFF };
