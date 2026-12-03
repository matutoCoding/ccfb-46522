import { buildCastle } from '../src/core/works';
import { raycastVoxel } from '../src/core/voxel';

const w = buildCastle();
const norm = (v: [number, number, number]): [number, number, number] => {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
};

// 模拟 VoxelViewer.frameModel 后的相机（精确参数）：maxDim=10, ty=3.36, dist=15
const origin: [number, number, number] = [9.3, 8.36, 12];
const target: [number, number, number] = [0, 3.36, 0];
const dir = norm([target[0] - origin[0], target[1] - origin[1], target[2] - origin[2]]);
console.log('cam dir', dir);
const hit = raycastVoxel(w.vox, w.grid, origin, dir, 400);
console.log('frame-center hit:', hit ? { voxel: hit.voxel, normal: hit.normal, dist: hit.distance } : null);

// 正南方水平射线打南墙/城门
const h2 = raycastVoxel(w.vox, w.grid, [0, 2.0, 12], norm([0, 0, -1]), 400);
console.log('south ray y=2m:', h2 ? { voxel: h2.voxel, normal: h2.normal, dist: h2.distance } : null);

// 从画布中心对应的真实 three 相机射线（用 three 在 node 里算）
import * as THREE from 'three';
const cam = new THREE.PerspectiveCamera(42, 1002 / 862, 0.01, 300);
cam.position.set(9.3, 8.36, 12);
cam.lookAt(0, 3.36, 0);
const rc = new THREE.Raycaster();
rc.setFromCamera(new THREE.Vector2(0, 0), cam);
const o = rc.ray.origin, d = rc.ray.direction;
const h3 = raycastVoxel(w.vox, w.grid, [o.x, o.y, o.z], [d.x, d.y, d.z], 400);
console.log('three NDC(0,0) hit:', h3 ? { voxel: h3.voxel, normal: h3.normal, dist: h3.distance } : null);

// 统计：从相机位置发出的射线在 1600x950 网格中心附近若干 NDC 点的命中率
let hits = 0, total = 0;
for (const nx of [-0.2, 0, 0.2]) for (const ny of [-0.2, 0, 0.2]) {
  rc.setFromCamera(new THREE.Vector2(nx, ny), cam);
  total++;
  const h = raycastVoxel(w.vox, w.grid, [rc.ray.origin.x, rc.ray.origin.y, rc.ray.origin.z], [rc.ray.direction.x, rc.ray.direction.y, rc.ray.direction.z], 400);
  if (h) hits++;
}
console.log(`NDC grid hits ${hits}/${total}`);
