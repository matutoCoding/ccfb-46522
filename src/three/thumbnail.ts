/**
 * 作品缩略图：用独立的一次性 WebGLRenderer 把体素场渲染成 dataURL，
 * 供作品库卡片与（可选）报告封面使用；渲染完立即释放上下文。
 */
import * as THREE from 'three';
import { GRID_N as N, VOXEL_SIZE } from '../core/grid';
import { buildChunkGeometry, createGrainTexture, type MeshSource } from './mesher';
import { CHUNK_COUNT_PER_AXIS as C } from '../core/grid';

export function renderThumbnail(source: MeshSource, sandHex: string, width = 384, height = 288): string {
  let renderer: THREE.WebGLRenderer | null = null;
  let grain: THREE.CanvasTexture | null = null;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#dceef7');
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.05, 200);

    scene.add(new THREE.HemisphereLight(0xfff6e6, 0xc7ad82, 1.1));
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.3);
    sun.position.set(7, 13, 8);
    scene.add(sun);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(40, 40),
      new THREE.MeshStandardMaterial({ color: '#e6d2a2', roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.01;
    scene.add(ground);

    grain = createGrainTexture();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, map: grain, bumpMap: grain, bumpScale: 0.012, roughness: 0.97,
    });

    // 计算包围盒
    let minX = N, minY = N, minZ = N, maxX = -1, maxY = -1, maxZ = -1;
    const occ = source.occ;
    for (let z = 0; z < N; z++)
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) {
          const i = x + 1 + 130 * (y + 1 + 130 * (z + 1));
          if (occ[i] === 1) {
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          }
        }
    const has = maxX >= 0;

    const group = new THREE.Group();
    for (let cz = 0; cz < C; cz++)
      for (let cy = 0; cy < C; cy++)
        for (let cx = 0; cx < C; cx++) {
          const built = buildChunkGeometry(source, cx, cy, cz, 'normal', sandHex);
          if (built) {
            const mesh = new THREE.Mesh(built.geometry, mat);
            group.add(mesh);
          }
        }
    scene.add(group);

    if (has) {
      const wx0 = (minX - N / 2) * VOXEL_SIZE, wx1 = (maxX + 1 - N / 2) * VOXEL_SIZE;
      const wy0 = minY * VOXEL_SIZE, wy1 = (maxY + 1) * VOXEL_SIZE;
      const wz0 = (minZ - N / 2) * VOXEL_SIZE, wz1 = (maxZ + 1 - N / 2) * VOXEL_SIZE;
      const cx = (wx0 + wx1) / 2, cy = Math.max(0.8, (wy0 + wy1) / 2), cz = (wz0 + wz1) / 2;
      const span = Math.max(wx1 - wx0, wy1 - wy0, wz1 - wz0);
      const dist = Math.max(4.5, span * 1.5 + 1.2);
      camera.position.set(cx + 0.72 * dist, cy + 0.5 * dist, cz + 0.86 * dist);
      camera.lookAt(cx, cy, cz);
    } else {
      camera.position.set(8, 6, 10);
      camera.lookAt(0, 2, 0);
    }

    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');

    group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    mat.dispose();
    grain.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    return url;
  } catch (err) {
    console.warn('缩略图渲染失败', err);
    try { renderer?.dispose(); renderer?.forceContextLoss(); } catch { /* noop */ }
    try { grain?.dispose(); } catch { /* noop */ }
    return '';
  }
}
