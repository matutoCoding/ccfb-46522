/**
 * 生成示例 OBJ：积木式海拱门（两座方墩 + 半圆拱券块）。
 * 运行：node scripts/make-sample-obj.mjs
 * 输出：public/samples/sea-arch.obj
 * 该文件仅用于在作品库「载入示例 OBJ」中验证导入 / 体素化链路。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'public', 'samples');
mkdirSync(outDir, { recursive: true });

const verts = [];
const faces = [];
let vCount = 0;

function addBox(cx, cy, cz, sx, sy, sz, rotZ = 0) {
  // 本地 8 角点（中心原点），绕 z 旋转后平移
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const local = [
    [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
    [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],
  ];
  const cos = Math.cos(rotZ), sin = Math.sin(rotZ);
  const base = vCount;
  for (const [x, y, z] of local) {
    const rx = x * cos - y * sin;
    const ry = x * sin + y * cos;
    verts.push(`${(cx + rx).toFixed(4)} ${(cy + ry).toFixed(4)} ${(cz + z).toFixed(4)}`);
    vCount++;
  }
  // 12 三角形（轴对齐 / 旋转后仍为盒体）
  const quads = [
    [0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1],
    [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0],
  ];
  for (const q of quads) {
    faces.push(`f ${base + q[0] + 1} ${base + q[1] + 1} ${base + q[2] + 1}`);
    faces.push(`f ${base + q[0] + 1} ${base + q[2] + 1} ${base + q[3] + 1}`);
  }
}

// 两座桥墩
addBox(-4.6, 2.2, 0, 3.2, 4.4, 3.0);
addBox(4.6, 2.2, 0, 3.2, 4.4, 3.0);
// 桥墩扩大基础
addBox(-4.6, 0.4, 0, 4.2, 0.8, 3.8);
addBox(4.6, 0.4, 0, 4.2, 0.8, 3.8);

// 半圆拱券：13 块楔形盒沿半径 R=4.6 的半圆排列（圆心 y=4.4）
const R = 4.6;
const blocks = 13;
for (let i = 0; i < blocks; i++) {
  const theta = Math.PI - (i / (blocks - 1)) * Math.PI; // π -> 0
  const cx = R * Math.cos(theta);
  const cy = 4.4 + R * Math.sin(theta);
  // 块沿切向长度 ~1.35，径向厚度 1.5，进深 3.0；绕 z 旋转 theta+90° 使长边切向
  const rot = theta - Math.PI / 2;
  addBox(cx, cy, 0, 1.5, 1.55, 3.0, rot);
}
// 拱顶锁石
addBox(0, 4.4 + R + 0.1, 0, 1.7, 1.9, 3.2);

const obj = [
  '# 示例作品：海拱门（积木拱券）— 沙铸系统导入测试用',
  '# 由 scripts/make-sample-obj.mjs 生成',
  'o sea-arch-sample',
  ...verts.map((v) => `v ${v}`),
  ...faces,
  '',
].join('\n');

writeFileSync(resolve(outDir, 'sea-arch.obj'), obj, 'utf8');
console.log(`written public/samples/sea-arch.obj: ${vCount} vertices, ${faces.length} triangles`);
