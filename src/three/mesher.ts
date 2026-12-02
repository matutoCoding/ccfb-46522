/**
 * 体素分块网格化（主线程 three.js）。
 *
 * 只输出暴露面（面剔除），每个 16³ 分块一个 BufferGeometry，
 * 编辑后仅重建脏块；顶点色承载：沙色颗粒变化、风化老化、雨后含水变暗、
 * 喷胶区域着色；UV 按世界坐标投影并重复采样程序化沙粒纹理。
 * 本模块不参与 Worker 推演，因此可以依赖 three / document。
 */
import * as THREE from 'three';
import {
  GRID_N as N,
  CHUNK_SIZE as CS,
  SX,
  Z_OFF,
  VOXEL_SIZE,
} from '../core/grid';
import { coordHash01 } from '../core/rng';
import { hexToRgb01 } from '../core/material';
import type { ColorMode } from '../core/types';

export interface MeshSource {
  occ: Uint8Array;
  glue?: Uint8Array;
  wet?: Uint8Array;
  wear?: Uint8Array;
}

export interface ChunkBuildResult {
  geometry: THREE.BufferGeometry;
  faceCount: number;
  vertexCount: number;
}

interface FaceDef {
  off: number;
  normal: [number, number, number];
  corners: Array<[number, number, number]>;
  /** 该面 UV 使用的两个世界轴：0=x 1=y 2=z，以及符号 */
  uvAxes: [number, number];
}

const FACES: FaceDef[] = [
  { off: 1, normal: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], uvAxes: [2, 1] },
  { off: -1, normal: [-1, 0, 0], corners: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]], uvAxes: [2, 1] },
  { off: SX, normal: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]], uvAxes: [0, 2] },
  { off: -SX, normal: [0, -1, 0], corners: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]], uvAxes: [0, 2] },
  { off: Z_OFF, normal: [0, 0, 1], corners: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]], uvAxes: [0, 1] },
  { off: -Z_OFF, normal: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], uvAxes: [0, 1] },
];

/** sRGB hex -> three 线性工作空间 RGB（与 THREE.Color 一致） */
function linearHex(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

const WEATHER_TARGET = linearHex('#ecdfc2');
const WET_TARGET = linearHex('#4b4034');
const GLUE_TARGET = linearHex('#9a6a35');
const HEAT_BLUE = linearHex('#2f7df6');

const UV_TILE_M = 0.22; // 每 0.22m 重复一次沙粒纹理

function mix3(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/** 计算单个体素的顶点色（线性空间） */
export function voxelColor(
  src: MeshSource,
  i: number,
  x: number,
  y: number,
  z: number,
  mode: ColorMode,
  sandLinear: [number, number, number],
): [number, number, number] {
  const g = src.glue ? src.glue[i] / 255 : 0;
  const w = src.wet ? src.wet[i] / 255 : 0;
  const wr = src.wear ? src.wear[i] / 255 : 0;
  const speck = 0.9 + 0.2 * coordHash01(x, y, z, 11);

  if (mode === 'glue') {
    let c: [number, number, number] = [sandLinear[0] * speck, sandLinear[1] * speck, sandLinear[2] * speck];
    if (g > 0.02) c = mix3(c, HEAT_BLUE, Math.min(0.92, g * 1.15));
    return c;
  }
  if (mode === 'wet') {
    let c: [number, number, number] = [sandLinear[0] * speck, sandLinear[1] * speck, sandLinear[2] * speck];
    c = mix3(c, HEAT_BLUE, Math.min(0.9, w * 0.95));
    return c;
  }

  let c: [number, number, number] = [sandLinear[0] * speck, sandLinear[1] * speck, sandLinear[2] * speck];
  // 风化老化：向浅沙灰偏移
  c = mix3(c, WEATHER_TARGET, wr * 0.55);
  // 雨后含水：整体压暗并偏冷
  const wetK = 1 - 0.5 * w;
  c = [c[0] * wetK, c[1] * wetK, c[2] * wetK * (1 + 0.06 * w)];
  c = mix3(c, WET_TARGET, w * 0.18);
  // 胶层：略深、偏琥珀
  const glueK = 1 - 0.16 * g;
  c = [c[0] * glueK, c[1] * glueK, c[2] * glueK];
  c = mix3(c, GLUE_TARGET, g * 0.22);
  return c;
}

/** 程序化沙粒噪点纹理（颜色贴图 + 凹凸共用） */
export function createGrainTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    // 近白灰噪点，避免过度压暗顶点色
    const base = 226 + Math.floor(Math.random() * 28);
    const speck = Math.random() < 0.06 ? -38 : 0;
    const v = Math.max(120, Math.min(255, base + speck));
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v - 4;
    img.data[i * 4 + 2] = v - 12;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** 构建一个分块的网格；无暴露面返回 null */
export function buildChunkGeometry(
  src: MeshSource,
  cx: number,
  cy: number,
  cz: number,
  mode: ColorMode,
  sandHex: string,
): ChunkBuildResult | null {
  const occ = src.occ;
  const sandLinear = linearHex(sandHex);
  const xStart = cx * CS;
  const yStart = cy * CS;
  const zStart = cz * CS;
  const xEnd = Math.min(N, xStart + CS);
  const yEnd = Math.min(N, yStart + CS);
  const zEnd = Math.min(N, zStart + CS);

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let faceCount = 0;
  let vertexBase = 0;

  const worldAxis = (axis: number, x: number, y: number, z: number, corner: [number, number, number]): number => {
    if (axis === 0) return (x - N / 2 + corner[0]) * VOXEL_SIZE;
    if (axis === 1) return (y + corner[1]) * VOXEL_SIZE;
    return (z - N / 2 + corner[2]) * VOXEL_SIZE;
  };

  for (let z = zStart; z < zEnd; z++) {
    for (let y = yStart; y < yEnd; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const i = x + 1 + SX * (y + 1 + SX * (z + 1));
        if (occ[i] !== 1) continue;
        const col = voxelColor(src, i, x, y, z, mode, sandLinear);

        for (const fd of FACES) {
          const ni = i + fd.off;
          if (ni < 0 || ni >= occ.length || occ[ni] === 1) continue;
          faceCount++;
          for (let k = 0; k < 4; k++) {
            const c = fd.corners[k];
            const wx = worldAxis(0, x, y, z, c);
            const wy = worldAxis(1, x, y, z, c);
            const wz = worldAxis(2, x, y, z, c);
            positions.push(wx, wy, wz);
            normals.push(fd.normal[0], fd.normal[1], fd.normal[2]);
            colors.push(col[0], col[1], col[2]);
            const uAxis = fd.uvAxes[0];
            const vAxis = fd.uvAxes[1];
            const uW = uAxis === 0 ? wx : uAxis === 1 ? wy : wz;
            const vW = vAxis === 0 ? wx : vAxis === 1 ? wy : wz;
            uvs.push(uW / UV_TILE_M, vW / UV_TILE_M);
          }
          indices.push(vertexBase, vertexBase + 1, vertexBase + 2);
          indices.push(vertexBase, vertexBase + 2, vertexBase + 3);
          vertexBase += 4;
        }
      }
    }
  }

  if (faceCount === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return { geometry: geo, faceCount, vertexCount: vertexBase };
}

/** 供缩略图 / 其他模块复用的沙色转换 */
export { hexToRgb01 };
