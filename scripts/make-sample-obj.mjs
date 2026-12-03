// 生成 public/samples/obelisk.obj —— 一座带三层基座的方尖碑（封闭网格，用于 OBJ 导入测试）。
// 运行：node scripts/make-sample-obj.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, '../public/samples/obelisk.obj');
mkdirSync(dirname(outPath), { recursive: true });

const verts = [];
const faces = [];
function addVertex(x, y, z) { verts.push([x, y, z]); return verts.length; }
// 轴对齐盒：中心 (cx,cy,cz)，尺寸 sx,sy,sz（y 为高度，底面在 y0）
function addBox(cx, y0, cz, sx, sy, sz) {
  const x0 = cx - sx / 2, x1 = cx + sx / 2, z0 = cz - sz / 2, z1 = cz + sz / 2, y1 = y0 + sy;
  const v = [
    addVertex(x0, y0, z0), addVertex(x1, y0, z0), addVertex(x1, y0, z1), addVertex(x0, y0, z1),
    addVertex(x0, y1, z0), addVertex(x1, y1, z0), addVertex(x1, y1, z1), addVertex(x0, y1, z1),
  ];
  const quad = (a, b, c, d) => faces.push([v[a], v[b], v[c]], [v[a], v[c], v[d]]);
  quad(0, 3, 2, 1); // 底
  quad(4, 5, 6, 7); // 顶
  quad(0, 1, 5, 4); // -z
  quad(1, 2, 6, 5); // +x
  quad(2, 3, 7, 6); // +z
  quad(3, 0, 4, 7); // -x
}
// 四棱锥台（方尖碑身）：底部半宽 b，顶部半宽 t，从 y0 到 y1
function addFrustum(cx, y0, cz, b, t, h) {
  const y1 = y0 + h;
  const v = [
    addVertex(cx - b, y0, cz - b), addVertex(cx + b, y0, cz - b), addVertex(cx + b, y0, cz + b), addVertex(cx - b, y0, cz + b),
    addVertex(cx - t, y1, cz - t), addVertex(cx + t, y1, cz - t), addVertex(cx + t, y1, cz + t), addVertex(cx - t, y1, cz + t),
  ];
  const quad = (a, b2, c, d) => faces.push([v[a], v[b2], v[c]], [v[a], v[c], v[d]]);
  quad(0, 3, 2, 1);
  quad(0, 1, 5, 4);
  quad(1, 2, 6, 5);
  quad(2, 3, 7, 6);
  quad(3, 0, 4, 7);
  // 顶部由锥尖封
  const tip = addVertex(cx, y1 + h * 0.55, cz);
  faces.push([v[4], v[5], tip], [v[5], v[6], tip], [v[6], v[7], tip], [v[7], v[4], tip]);
}

// 三层台阶基座
addBox(0, 0, 0, 6.0, 0.5, 6.0);
addBox(0, 0.5, 0, 4.8, 0.5, 4.8);
addBox(0, 1.0, 0, 3.6, 0.6, 3.6);
// 碑身（收分）+ 锥顶
addFrustum(0, 1.6, 0, 1.15, 0.62, 7.2);
addFrustum(0, 8.8, 0, 0.62, 0.0, 1.1);

let obj = '# obelisk.obj — 沙雕工坊测试用封闭方尖碑网格\n';
obj += 'o Obelisk\n';
for (const [x, y, z] of verts) obj += `v ${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)}\n`;
obj += 's off\n';
for (const f of faces) obj += `f ${f[0]} ${f[1]} ${f[2]}\n`;
writeFileSync(outPath, obj, 'utf8');
console.log(`written ${outPath}: ${verts.length} vertices, ${faces.length} triangles`);
