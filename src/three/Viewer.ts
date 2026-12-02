/**
 * VoxelViewer —— 主 three.js 视口封装。
 *
 * 职责：渲染分块体素网格、日照/阴影、地面与参考网格、
 * 稳定性风险叠加（红=悬挑风险 / 橙=薄壁）、工序层高亮、
 * 段定位标记、笔刷光标；提供基于 DDA 的体素拾取（不做网格 raycast，
 * 200 万体素下指针移动依然零压力）。
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  GRID_N as N,
  CHUNK_COUNT_PER_AXIS as C,
  VOXEL_SIZE,
  worldToVoxelFloat,
  voxelCenterWorld,
  vid,
} from '../core/grid';
import type { ColorMode } from '../core/types';
import { buildChunkGeometry, createGrainTexture, type MeshSource } from './mesher';

export interface PickHit {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number; // 命中面法线（指向空气）
}

export interface MarkerPoint {
  x: number; y: number; z: number; // 内网格坐标（尖端）
  level: 'high' | 'medium' | 'low';
}

const RISK_RED = new THREE.Color('#ff3b30');
const RISK_ORANGE = new THREE.Color('#ff9500');
const HIGHLIGHT_YELLOW = new THREE.Color('#ffd60a');

export class VoxelViewer {
  readonly container: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly canvas: HTMLCanvasElement;

  private material: THREE.MeshStandardMaterial;
  private grain: THREE.CanvasTexture;
  private chunkGroup = new THREE.Group();
  private chunkMeshes = new Map<number, THREE.Mesh>();
  private overlayMesh: THREE.InstancedMesh | null = null;
  private highlightMesh: THREE.InstancedMesh | null = null;
  private markerGroup = new THREE.Group();
  private cursor: THREE.Mesh;
  private cursorMat: THREE.MeshBasicMaterial;
  private raycaster = new THREE.Raycaster();
  private resizeObs: ResizeObserver;
  private raf = 0;
  private disposed = false;
  private source: MeshSource | null = null;
  private colorMode: ColorMode = 'normal';
  private sandHex = '#d8b37a';
  private clock = new THREE.Clock();

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.canvas = this.renderer.domElement;
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.touchAction = 'none';
    container.appendChild(this.canvas);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#d7ecf6');
    this.scene.fog = new THREE.Fog('#d7ecf6', 24, 48);

    this.camera = new THREE.PerspectiveCamera(42, (container.clientWidth || 800) / (container.clientHeight || 600), 0.05, 200);
    this.camera.position.set(9.5, 7.2, 11.5);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.target.set(0, 2.6, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.0;
    this.controls.maxDistance = 32;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.update();

    // 灯光
    const hemi = new THREE.HemisphereLight(0xfff6e6, 0xc7ad82, 1.05);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.4);
    sun.position.set(7, 13, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 34;
    sun.shadow.camera.left = -7;
    sun.shadow.camera.right = 7;
    sun.shadow.camera.top = 9;
    sun.shadow.camera.bottom = -3;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xdfeeff, 0.55);
    fill.position.set(-9, 6, -7);
    this.scene.add(fill);

    // 地面 + 参考网格
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(46, 46),
      new THREE.MeshStandardMaterial({ color: '#e6d2a2', roughness: 1, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);
    const grid = new THREE.GridHelper(16, 32, 0x9a8656, 0xb9a574);
    grid.position.y = 0.002;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.32;
    this.scene.add(grid);

    // 沙体材质（顶点色 + 程序化沙粒）
    this.grain = createGrainTexture();
    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this.grain,
      bumpMap: this.grain,
      bumpScale: 0.012,
      roughness: 0.97,
      metalness: 0,
    });

    this.scene.add(this.chunkGroup);
    this.scene.add(this.markerGroup);

    // 笔刷光标（线框球）
    this.cursorMat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.9 });
    this.cursor = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12), this.cursorMat);
    this.cursor.visible = false;
    this.scene.add(this.cursor);

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);

    const loop = (): void => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      const t = this.clock.getElapsedTime();
      this.controls.update();
      // 标记点轻微脉冲
      this.markerGroup.children.forEach((m, i) => {
        const s = 1 + 0.18 * Math.sin(t * 3 + i);
        m.scale.setScalar(s);
      });
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  get domElement(): HTMLCanvasElement {
    return this.canvas;
  }

  /** 设置数据源与着色模式；会全量重建分块网格 */
  setSource(source: MeshSource | null, mode: ColorMode = 'normal', sandHex?: string): void {
    this.source = source;
    this.colorMode = mode;
    if (sandHex) this.sandHex = sandHex;
    this.rebuildAll();
  }

  setColorMode(mode: ColorMode): void {
    if (mode === this.colorMode) return;
    this.colorMode = mode;
    this.rebuildAll();
  }

  setSandColor(hex: string): void {
    if (hex === this.sandHex) return;
    this.sandHex = hex;
    this.rebuildAll();
  }

  private keyOf(cx: number, cy: number, cz: number): number {
    return cx + C * (cy + C * cz);
  }

  /** 重建指定脏块键 */
  rebuildKeys(keys: number[]): void {
    if (!this.source) return;
    for (const key of keys) {
      const cz = Math.floor(key / (C * C));
      const rem = key - cz * C * C;
      const cy = Math.floor(rem / C);
      const cx = rem - cy * C;
      const built = buildChunkGeometry(this.source, cx, cy, cz, this.colorMode, this.sandHex);
      const existing = this.chunkMeshes.get(key);
      if (!built) {
        if (existing) {
          this.chunkGroup.remove(existing);
          existing.geometry.dispose();
          this.chunkMeshes.delete(key);
        }
        continue;
      }
      if (existing) {
        existing.geometry.dispose();
        existing.geometry = built.geometry;
      } else {
        const mesh = new THREE.Mesh(built.geometry, this.material);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.chunkKey = key;
        this.chunkMeshes.set(key, mesh);
        this.chunkGroup.add(mesh);
      }
    }
  }

  /** 全量重建（初始加载 / 周快照切换 / 着色或沙色变化） */
  rebuildAll(): void {
    const keys: number[] = [];
    for (let cz = 0; cz < C; cz++)
      for (let cy = 0; cy < C; cy++)
        for (let cx = 0; cx < C; cx++) keys.push(this.keyOf(cx, cy, cz));
    this.rebuildKeys(keys);
  }

  /**
   * 风险叠加掩码：bit1 悬挑红、bit2 薄壁橙、同时命中偏红橙。
   * 传 null 清除。
   */
  setRiskMask(mask: Uint8Array | null): void {
    this.clearOverlay('risk');
    if (!mask) return;
    const positions: number[] = [];
    const colors: THREE.Color[] = [];
    for (let z = 0; z < N; z++)
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) {
          const i = vid(x, y, z);
          const flag = mask[i];
          if (!flag) continue;
          const w = voxelCenterWorld(x, y, z);
          positions.push(w.wx, w.wy, w.wz);
          if ((flag & 1) && (flag & 2)) colors.push(new THREE.Color('#ff5e3a'));
          else if (flag & 1) colors.push(RISK_RED);
          else colors.push(RISK_ORANGE);
        }
    if (positions.length === 0) return;
    const geo = new THREE.BoxGeometry(VOXEL_SIZE * 1.06, VOXEL_SIZE * 1.06, VOXEL_SIZE * 1.06);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.82, depthWrite: false });
    const mesh = new THREE.InstancedMesh(geo, mat, positions.length / 3);
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    for (let k = 0; k < positions.length / 3; k++) {
      p.set(positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]);
      m.makeTranslation(p.x, p.y, p.z);
      mesh.setMatrixAt(k, m);
      mesh.setColorAt(k, colors[k]);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.renderOrder = 5;
    this.scene.add(mesh);
    this.overlayMesh = mesh;
  }

  /** 工序层高亮掩码（同色黄） */
  setHighlightMask(mask: Uint8Array | null): void {
    this.clearOverlay('highlight');
    if (!mask) return;
    const cells: Array<[number, number, number]> = [];
    for (let z = 0; z < N; z++)
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) if (mask[vid(x, y, z)]) cells.push([x, y, z]);
    if (cells.length === 0) return;
    const geo = new THREE.BoxGeometry(VOXEL_SIZE * 1.04, VOXEL_SIZE * 1.04, VOXEL_SIZE * 1.04);
    const mat = new THREE.MeshBasicMaterial({ color: HIGHLIGHT_YELLOW, transparent: true, opacity: 0.35, depthWrite: false });
    const mesh = new THREE.InstancedMesh(geo, mat, cells.length);
    const m = new THREE.Matrix4();
    cells.forEach(([x, y, z], k) => {
      const w = voxelCenterWorld(x, y, z);
      m.makeTranslation(w.wx, w.wy, w.wz);
      mesh.setMatrixAt(k, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.renderOrder = 4;
    this.scene.add(mesh);
    this.highlightMesh = mesh;
  }

  private clearOverlay(which: 'risk' | 'highlight'): void {
    const m = which === 'risk' ? this.overlayMesh : this.highlightMesh;
    if (m) {
      this.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      this.overlayMesh = null;
      this.highlightMesh = null;
    }
  }

  /** 段定位标记球 */
  setMarkers(points: MarkerPoint[]): void {
    for (const child of [...this.markerGroup.children]) {
      this.markerGroup.remove(child);
      (child as THREE.Mesh).geometry?.dispose?.();
      ((child as THREE.Mesh).material as THREE.Material)?.dispose?.();
    }
    for (const p of points.slice(0, 12)) {
      const w = voxelCenterWorld(p.x, p.y, p.z);
      const color = p.level === 'high' ? 0xff2d20 : p.level === 'medium' ? 0xff8a00 : 0xffd60a;
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(0.075, 16, 12),
        new THREE.MeshBasicMaterial({ color }),
      );
      sphere.position.set(w.wx, w.wy, w.wz);
      this.markerGroup.add(sphere);
      // 立杆到地面，便于定位
      const h = Math.max(0.05, w.wy);
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.012, 0.012, h, 6),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55 }),
      );
      pole.position.set(w.wx, h / 2, w.wz);
      this.markerGroup.add(pole);
    }
  }

  /** 笔刷光标：pos 为体素坐标（可空隐藏），radiusVox 为球半径 */
  setBrushCursor(pos: { x: number; y: number; z: number } | null, radiusVox: number, color: number = 0xffffff): void {
    if (!pos) {
      this.cursor.visible = false;
      return;
    }
    const w = voxelCenterWorld(pos.x, pos.y, pos.z);
    this.cursor.visible = true;
    this.cursor.position.set(w.wx, w.wy, w.wz);
    const r = Math.max(VOXEL_SIZE * 0.5, radiusVox * VOXEL_SIZE);
    this.cursor.scale.setScalar(r);
    this.cursorMat.color.setHex(color);
  }

  /** 体素 DDA 拾取：返回指针射线命中的第一个实心体素与进入面法线 */
  pickVoxel(clientX: number, clientY: number, source: MeshSource): PickHit | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const o = this.raycaster.ray.origin;
    const d = this.raycaster.ray.direction;

    // 转到体素坐标空间（均匀缩放：位置 /VS 并平移到 [0,N]，方向分量 /VS）
    const ox = o.x / VOXEL_SIZE + N / 2;
    const oy = o.y / VOXEL_SIZE;
    const oz = o.z / VOXEL_SIZE + N / 2;
    const dx = d.x / VOXEL_SIZE;
    const dy = d.y / VOXEL_SIZE;
    const dz = d.z / VOXEL_SIZE;

    // 射线与网格盒 [0,N]^3 的 slab 裁剪
    let tmin = -Infinity;
    let tmax = Infinity;
    const clipAxis = (o0: number, d0: number): boolean => {
      if (Math.abs(d0) < 1e-12) return o0 >= 0 && o0 <= N;
      let t1 = (0 - o0) / d0;
      let t2 = (N - o0) / d0;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      return true;
    };
    if (!clipAxis(ox, dx) || !clipAxis(oy, dy) || !clipAxis(oz, dz)) return null;
    if (tmax < Math.max(0, tmin)) return null;
    const tStart = Math.max(0, tmin);
    // 局部参数 τ 从入口点起算：全局 t = tStart + τ
    const tauMax = tmax - tStart;

    // 入口点所在体素
    const px = ox + dx * tStart;
    const py = oy + dy * tStart;
    const pz = oz + dz * tStart;
    let x = Math.floor(px);
    let y = Math.floor(py);
    let z = Math.floor(pz);
    if (x >= N) x = N - 1;
    if (y >= N) y = N - 1;
    if (z >= N) z = N - 1;
    if (x < 0) x = 0;
    if (y < 0) y = 0;
    if (z < 0) z = 0;

    const stepX = dx > 0 ? 1 : -1;
    const stepY = dy > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;
    const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
    const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
    // 到当前格子下一个边界的参数距离（恒正；t 与 P=O+D*t 同参数）
    let tMaxX = dx !== 0 ? (dx > 0 ? x + 1 - px : px - x) / Math.abs(dx) : Infinity;
    let tMaxY = dy !== 0 ? (dy > 0 ? y + 1 - py : py - y) / Math.abs(dy) : Infinity;
    let tMaxZ = dz !== 0 ? (dz > 0 ? z + 1 - pz : pz - z) / Math.abs(dz) : Infinity;

    let nx = 0, ny = 0, nz = 0;
    for (let iter = 0; iter < 600; iter++) {
      if (x >= 0 && y >= 0 && z >= 0 && x < N && y < N && z < N) {
        if (source.occ[vid(x, y, z)] === 1) {
          return { x, y, z, nx, ny, nz };
        }
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        if (tMaxX > tauMax + 1e-6) break;
        x += stepX;
        tMaxX += tDeltaX;
        nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY < tMaxZ) {
        if (tMaxY > tauMax + 1e-6) break;
        y += stepY;
        tMaxY += tDeltaY;
        nx = 0; ny = -stepY; nz = 0;
      } else {
        if (tMaxZ > tauMax + 1e-6) break;
        z += stepZ;
        tMaxZ += tDeltaZ;
        nx = 0; ny = 0; nz = -stepZ;
      }
    }
    return null;
  }

  /** 按体素包围盒取景 */
  frameBounds(b?: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null): void {
    let cx = 0, cy = 2.6, cz = 0, span = 8;
    if (b) {
      const wx0 = (b.minX - N / 2) * VOXEL_SIZE;
      const wx1 = (b.maxX + 1 - N / 2) * VOXEL_SIZE;
      const wy0 = b.minY * VOXEL_SIZE;
      const wy1 = (b.maxY + 1) * VOXEL_SIZE;
      const wz0 = (b.minZ - N / 2) * VOXEL_SIZE;
      const wz1 = (b.maxZ + 1 - N / 2) * VOXEL_SIZE;
      cx = (wx0 + wx1) / 2;
      cy = (wy0 + wy1) / 2;
      cz = (wz0 + wz1) / 2;
      span = Math.max(wx1 - wx0, wy1 - wy0, wz1 - wz0);
    }
    this.controls.target.set(cx, Math.max(0.8, cy), cz);
    const dist = Math.max(4.5, span * 1.55 + 1.5);
    const dir = new THREE.Vector3(0.72, 0.52, 0.86).normalize();
    this.camera.position.set(cx + dir.x * dist, cy + dir.y * dist, cz + dir.z * dist);
    this.controls.update();
  }

  focusPoint(wx: number, wy: number, wz: number, distance: number = 4.2): void {
    const target = new THREE.Vector3(wx, Math.max(0.3, wy), wz);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(target);
    this.camera.position.copy(target).addScaledVector(dir, distance);
    this.controls.update();
  }

  setOrbitEnabled(enabled: boolean): void {
    this.controls.enabled = true;
    if (enabled) {
      this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      this.controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
      this.controls.touches.ONE = THREE.TOUCH.ROTATE;
    } else {
      // 雕刻模式：左键 / 单指留给笔刷，右键旋转、双指缩放旋转
      this.controls.mouseButtons.LEFT = null as unknown as THREE.MOUSE;
      this.controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
      this.controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
      this.controls.touches.ONE = null as unknown as THREE.TOUCH;
      this.controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
    }
  }

  resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.controls.dispose();
    this.clearOverlay('risk');
    this.clearOverlay('highlight');
    for (const mesh of this.chunkMeshes.values()) mesh.geometry.dispose();
    this.chunkMeshes.clear();
    this.material.dispose();
    this.grain.dispose();
    this.cursor.geometry.dispose();
    this.cursorMat.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}
