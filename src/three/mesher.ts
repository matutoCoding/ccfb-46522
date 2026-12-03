// 分块体素网格化：只输出暴露面，生成可直接交给 THREE.BufferGeometry 的数组。
// 颜色按体素确定性哈希做沙粒色差，胶场染成胶结暗琥珀色，wet 驱动雨后变暗。
import type { GridDim } from '../core/types';
import { CHUNK } from '../core/voxel';

export interface ChunkMeshData {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  faceCount: number;
}

/** sRGB(0..1) -> linear（three 顶点色按线性工作流） */
function lin(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const SAND_RGB: [number, number, number] = [0.86, 0.72, 0.50]; // 暖沙
const GLUE_RGB: [number, number, number] = [0.52, 0.36, 0.18];  // 胶结暗琥珀

function hash3(x: number, y: number, z: number, salt: number): number {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + salt * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// 6 个面：法线 + 4 角点（相对体素最小角，顺序已保证绕序与法线一致）
interface FaceDef { n: [number, number, number]; corners: Array<[number, number, number]>; axis: 0 | 1 | 2; }
const FACES: FaceDef[] = [
  { n: [1, 0, 0], axis: 0, corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },       // +X
  { n: [-1, 0, 0], axis: 0, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },      // -X
  { n: [0, 1, 0], axis: 1, corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },       // +Y
  { n: [0, -1, 0], axis: 1, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },      // -Y
  { n: [0, 0, 1], axis: 2, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },       // +Z
  { n: [0, 0, -1], axis: 2, corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },      // -Z
];
// 每个面的邻居偏移（体素索引增量）
const NEIGH_OFFSET: Array<[number, number, number]> = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];

const UV_SCALE = 3.2; // 每米纹理重复数（沙粒 bump）

export interface MesherOptions {
  wet?: number;        // 0..1 雨后湿润
  colorSalt?: number;  // 颜色随机盐（作品 id 哈希）
  showGlueTint?: boolean;
  /** 仅构建该 chunk；cx/cy/cz 为 chunk 坐标 */
  chunk: { cx: number; cy: number; cz: number };
}

export function buildChunkMesh(
  vox: Uint8Array, glue: Uint8Array | null, g: GridDim, opts: MesherOptions,
): ChunkMeshData | null {
  const { nx, ny, nz, vs } = g;
  const { cx, cy, cz } = opts.chunk;
  const xStart = cx * CHUNK, yStart = cy * CHUNK, zStart = cz * CHUNK;
  const xEnd = Math.min(nx, xStart + CHUNK);
  const yEnd = Math.min(ny, yStart + CHUNK);
  const zEnd = Math.min(nz, zStart + CHUNK);
  if (xStart >= nx || yStart >= ny || zStart >= nz) return null;

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const halfX = (nx * vs) / 2;
  const halfZ = (nz * vs) / 2;
  const wet = opts.wet ?? 0;
  const salt = opts.colorSalt ?? 1;
  const tintGlue = opts.showGlueTint !== false;
  let faceCount = 0;
  let vertBase = 0;

  const idxOf = (x: number, y: number, z: number) => x + nx * (z + nz * y);
  const occupied = (x: number, y: number, z: number): boolean => {
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return false;
    return vox[idxOf(x, y, z)] !== 0;
  };

  for (let y = yStart; y < yEnd; y++) {
    for (let z = zStart; z < zEnd; z++) {
      for (let x = xStart; x < xEnd; x++) {
        const i = idxOf(x, y, z);
        if (!vox[i]) continue;

        // 体素基色
        const hv = hash3(x, y, z, salt);
        const grain = 0.9 + hv * 0.2;                 // 沙粒色差 ±10%
        const band = (y % 4 === 0) ? 0.965 : 1;       // 夯层弱色带（约 0.2m 一层）
        let r = SAND_RGB[0] * grain * band;
        let gg = SAND_RGB[1] * grain * band;
        let b = SAND_RGB[2] * grain * band;
        const gl = glue ? glue[i] / 255 : 0;
        if (tintGlue && gl > 0.02) {
          const m = Math.min(0.8, gl * 0.85);
          r = r * (1 - m) + GLUE_RGB[0] * m;
          gg = gg * (1 - m) + GLUE_RGB[1] * m;
          b = b * (1 - m) + GLUE_RGB[2] * m;
        }
        // 雨后变暗、偏冷
        const wm = 1 - 0.4 * wet;
        r *= wm; gg *= wm * (1 - 0.02 * wet); b *= wm * (1 + 0.03 * wet);
        const cr = lin(Math.min(1, r));
        const cg = lin(Math.min(1, gg));
        const cb = lin(Math.min(1, b));

        for (let f = 0; f < 6; f++) {
          const off = NEIGH_OFFSET[f];
          if (occupied(x + off[0], y + off[1], z + off[2])) continue; // 内面剔除
          const face = FACES[f];
          faceCount++;
          for (let k = 0; k < 4; k++) {
            const c = face.corners[k];
            const wx = (x + c[0]) * vs - halfX;
            const wy = (y + c[1]) * vs;
            const wz = (z + c[2]) * vs - halfZ;
            positions.push(wx, wy, wz);
            normals.push(face.n[0], face.n[1], face.n[2]);
            colors.push(cr, cg, cb);
            // 平面 UV：取面内两轴的世界坐标
            let u = 0, v = 0;
            if (face.axis === 0) { u = wz; v = wy; }
            else if (face.axis === 1) { u = wx; v = wz; }
            else { u = wx; v = wy; }
            uvs.push(u * UV_SCALE, v * UV_SCALE);
          }
          indices.push(vertBase, vertBase + 1, vertBase + 2, vertBase, vertBase + 2, vertBase + 3);
          vertBase += 4;
        }
      }
    }
  }

  if (faceCount === 0) return null;
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
    faceCount,
  };
}

/** 遍历全部 chunk 坐标 */
export function eachChunk(g: GridDim, fn: (c: { cx: number; cy: number; cz: number }) => void): void {
  const cx = Math.ceil(g.nx / CHUNK), cy = Math.ceil(g.ny / CHUNK), cz = Math.ceil(g.nz / CHUNK);
  for (let y = 0; y < cy; y++) {
    for (let z = 0; z < cz; z++) {
      for (let x = 0; x < cx; x++) fn({ cx: x, cy: y, cz: z });
    }
  }
}
