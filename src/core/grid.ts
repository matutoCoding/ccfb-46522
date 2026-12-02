/**
 * 体素网格定义。
 *
 * 内网格 NX=NY=NZ=128，体素总数 128^3 = 2,097,152（>= 200 万的规模要求）。
 * 存储使用每轴外扩 1 圈的填充网格 (N+2)^3 = 130^3 = 2,197,000，
 * 外圈恒为空，从而所有六邻接访问都不需要边界判断。
 *
 * 坐标约定：x 向右、y 向上、z 向屏幕外（相机初始位于 +z 一侧）。
 * 世界单位为米，单个体素边长 VOXEL_SIZE = 0.06 m，
 * 因此网格覆盖 7.68m × 7.68m × 7.68m，符合沙雕节大型作品尺度。
 */

export const GRID_N = 128;
export const PAD = 1;
export const SX = GRID_N + PAD * 2; // 130 —— x 方向步长
export const SY = GRID_N + PAD * 2; // 130 —— y 方向层步长
export const SZ = GRID_N + PAD * 2; // 130 —— z 方向步长
export const CELLS = SX * SY * SZ; // 2,197,000（含填充圈）
export const INNER_CELLS = GRID_N * GRID_N * GRID_N; // 2,097,152

/** 每个体素对应的世界边长（米） */
export const VOXEL_SIZE = 0.06;

/** 分块网格边长（体素），用于 three.js 分块重建 */
export const CHUNK_SIZE = 16;
export const CHUNK_COUNT_PER_AXIS = Math.ceil(GRID_N / CHUNK_SIZE); // 8

/** y 轴邻接偏移 / z 轴邻接偏移（x 轴偏移为 ±1） */
export const Y_OFF = SX;
export const Z_OFF = SX * SY;

/** 内网格坐标 (x,y,z) -> 填充数组下标 */
export function vid(x: number, y: number, z: number): number {
  return x + PAD + SX * (y + PAD + SY * (z + PAD));
}

/** 填充数组下标 -> 内网格坐标 */
export function decodeVid(i: number): { x: number; y: number; z: number } {
  const iz = Math.floor(i / Z_OFF);
  const rem = i - iz * Z_OFF;
  const iy = Math.floor(rem / SX);
  const ix = rem - iy * SX;
  return { x: ix - PAD, y: iy - PAD, z: iz - PAD };
}

/** 体素中心 -> 世界坐标（米） */
export function voxelCenterWorld(x: number, y: number, z: number): {
  wx: number;
  wy: number;
  wz: number;
} {
  return {
    wx: (x - GRID_N / 2 + 0.5) * VOXEL_SIZE,
    wy: (y + 0.5) * VOXEL_SIZE,
    wz: (z - GRID_N / 2 + 0.5) * VOXEL_SIZE,
  };
}

/** 体素最小角 -> 世界坐标 */
export function voxelMinWorld(x: number, y: number, z: number): {
  wx: number;
  wy: number;
  wz: number;
} {
  return {
    wx: (x - GRID_N / 2) * VOXEL_SIZE,
    wy: y * VOXEL_SIZE,
    wz: (z - GRID_N / 2) * VOXEL_SIZE,
  };
}

/** 世界坐标 -> 浮点体素坐标（cell 单位，floor 即体素下标） */
export function worldToVoxelFloat(wx: number, wy: number, wz: number): {
  vx: number;
  vy: number;
  vz: number;
} {
  return {
    vx: wx / VOXEL_SIZE + GRID_N / 2,
    vy: wy / VOXEL_SIZE,
    vz: wz / VOXEL_SIZE + GRID_N / 2,
  };
}

/** 网格整体世界包围盒 */
export const GRID_WORLD_BOUNDS = {
  minX: (-GRID_N / 2) * VOXEL_SIZE,
  maxX: (GRID_N / 2) * VOXEL_SIZE,
  minY: 0,
  maxY: GRID_N * VOXEL_SIZE,
  minZ: (-GRID_N / 2) * VOXEL_SIZE,
  maxZ: (GRID_N / 2) * VOXEL_SIZE,
};
