// 基于 three.js 的体素场景查看器：分块合并网格 + 面剔除、分析旗标 Instanced 叠加、
// 笔刷球预览、最大悬挑标记、雨后粒子、DDA 体素拾取、OrbitControls、自适应与资源销毁。
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { buildChunkMesh } from './mesher';
import { CHUNK, chunkRangeAround, raycastVoxel, voxelCenterWorld } from '../core/voxel';
import type { RayHit } from '../core/voxel';
import type { GridDim, VoxelPos } from '../core/types';

function nextFrame(): Promise<void> {
  return new Promise((r) => requestAnimationFrame(() => r()));
}

export interface ViewerModelOptions {
  wet?: number;
  colorSalt?: number;
  showGlueTint?: boolean;
}

function makeGrainTexture(): THREE.CanvasTexture {
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const n = 128 + (Math.random() - 0.5) * 70;
    img.data[i * 4] = n; img.data[i * 4 + 1] = n; img.data[i * 4 + 2] = n; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  // 少量粗颗粒
  for (let k = 0; k < 900; k++) {
    const x = Math.random() * size, y = Math.random() * size, r = Math.random() * 1.6 + 0.4;
    ctx.fillStyle = `rgba(${90 + Math.random() * 60},${80 + Math.random() * 50},${60 + Math.random() * 40},0.5)`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 1);
  return tex;
}

export class VoxelViewer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly domElement: HTMLCanvasElement;

  private container: HTMLElement;
  private chunkGroup = new THREE.Group();
  private chunkMeshes = new Map<string, THREE.Mesh>();
  private sandMaterial: THREE.MeshStandardMaterial;
  private grainTex: THREE.CanvasTexture;
  private flagGroup = new THREE.Group();
  private overhangInst: THREE.InstancedMesh | null = null;
  private thinInst: THREE.InstancedMesh | null = null;
  private brushMesh: THREE.Mesh;
  private marker: THREE.Mesh;
  private markerRing: THREE.Mesh;
  private band: THREE.Mesh;
  private bandEdges: THREE.LineSegments;
  private rainPoints: THREE.Points;
  private rainPos: Float32Array;
  private rainVel: Float32Array;
  private rainCount = 1400;
  private rainIntensity = 0;
  private rainTarget = 0;
  private rainWind: [number, number] = [0, 0];

  private g: GridDim | null = null;
  vox: Uint8Array | null = null;
  glue: Uint8Array | null = null;
  wet = 0;
  colorSalt = 1;

  private raf = 0;
  private ro: ResizeObserver;
  private clock = new THREE.Clock();
  private raycaster = new THREE.Raycaster();
  private buildToken = 0;
  private disposed = false;
  private sun: THREE.DirectionalLight;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.domElement = this.renderer.domElement;
    this.domElement.style.display = 'block';
    this.domElement.style.touchAction = 'none';
    container.appendChild(this.domElement);

    this.scene.background = new THREE.Color(0xeef2f6);
    this.scene.fog = new THREE.Fog(0xeef2f6, 28, 70);

    this.camera = new THREE.PerspectiveCamera(42, (container.clientWidth || 800) / (container.clientHeight || 600), 0.02, 300);
    this.camera.position.set(9, 7, 11);

    this.controls = new OrbitControls(this.camera, this.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.4;
    this.controls.maxDistance = 60;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.target.set(0, 1.6, 0);

    // 灯光
    const hemi = new THREE.HemisphereLight(0xdfeeff, 0xb08d5e, 1.15);
    this.scene.add(hemi);
    this.sun = new THREE.DirectionalLight(0xfff0d4, 2.4);
    this.sun.position.set(10, 16, 8);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 60;
    const sc = this.sun.shadow.camera as THREE.OrthographicCamera;
    sc.left = -13; sc.right = 13; sc.top = 13; sc.bottom = -13;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    // 地面
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 80),
      new THREE.MeshStandardMaterial({ color: 0xe6d3a8, roughness: 1, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);
    const grid = new THREE.GridHelper(30, 30, 0x9a885f, 0xd3c191);
    grid.position.y = 0.004;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.32;
    this.scene.add(grid);

    // 沙材质（顶点色 + 颗粒 bump）
    this.grainTex = makeGrainTexture();
    this.sandMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      bumpMap: this.grainTex,
      bumpScale: 0.012,
    });

    this.scene.add(this.chunkGroup);
    this.scene.add(this.flagGroup);

    // 笔刷预览球
    this.brushMesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 28, 18),
      new THREE.MeshBasicMaterial({ color: 0x35d0ff, transparent: true, opacity: 0.18, depthWrite: false }),
    );
    this.brushMesh.visible = false;
    this.scene.add(this.brushMesh);
    const brushWire = new THREE.Mesh(
      new THREE.SphereGeometry(1.001, 20, 12),
      new THREE.MeshBasicMaterial({ color: 0x35d0ff, wireframe: true, transparent: true, opacity: 0.5 }),
    );
    this.brushMesh.add(brushWire);

    // 最大悬挑标记
    this.marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 18, 14),
      new THREE.MeshBasicMaterial({ color: 0xff1f1f, depthTest: false }),
    );
    this.marker.renderOrder = 20;
    this.marker.visible = false;
    this.scene.add(this.marker);
    this.markerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.16, 0.22, 32),
      new THREE.MeshBasicMaterial({ color: 0xff1f1f, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.markerRing.renderOrder = 20;
    this.markerRing.visible = false;
    this.scene.add(this.markerRing);

    // 分层高亮带（堆塑工序演示）
    this.band = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: 0x35d0ff, transparent: true, opacity: 0.13, depthWrite: false }),
    );
    this.band.visible = false;
    this.band.renderOrder = 5;
    this.scene.add(this.band);
    this.bandEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0x18a8d8, transparent: true, opacity: 0.9 }),
    );
    this.bandEdges.visible = false;
    this.bandEdges.renderOrder = 6;
    this.scene.add(this.bandEdges);

    // 雨粒子
    this.rainPos = new Float32Array(this.rainCount * 3);
    this.rainVel = new Float32Array(this.rainCount);
    for (let i = 0; i < this.rainCount; i++) {
      this.rainPos[i * 3] = (Math.random() - 0.5) * 16;
      this.rainPos[i * 3 + 1] = Math.random() * 12;
      this.rainPos[i * 3 + 2] = (Math.random() - 0.5) * 16;
      this.rainVel[i] = 8 + Math.random() * 6;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rainPoints = new THREE.Points(rainGeo, new THREE.PointsMaterial({
      color: 0x8fb8e6, size: 0.045, transparent: true, opacity: 0, depthWrite: false,
    }));
    this.rainPoints.frustumCulled = false;
    this.scene.add(this.rainPoints);

    this.ro = new ResizeObserver(() => this.handleResize());
    this.ro.observe(container);

    this.loop();
  }

  private handleResize(): void {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta());
    this.controls.update();

    // 雨
    this.rainIntensity += (this.rainTarget - this.rainIntensity) * Math.min(1, dt * 3);
    const rm = this.rainPoints.material as THREE.PointsMaterial;
    rm.opacity = this.rainIntensity * 0.75;
    if (this.rainIntensity > 0.02 && this.g) {
      const gw = this.g.nx * this.g.vs, gd = this.g.nz * this.g.vs, gh = this.g.ny * this.g.vs;
      for (let i = 0; i < this.rainCount; i++) {
        let y = this.rainPos[i * 3 + 1] - this.rainVel[i] * dt;
        let x = this.rainPos[i * 3] + this.rainWind[0] * 2.2 * dt;
        let z = this.rainPos[i * 3 + 2] + this.rainWind[1] * 2.2 * dt;
        if (y < 0) { y = gh + Math.random() * 3; x = (Math.random() - 0.5) * gw; z = (Math.random() - 0.5) * gd; }
        if (x < -gw / 2 - 2) x = gw / 2 + 2; if (x > gw / 2 + 2) x = -gw / 2 - 2;
        if (z < -gd / 2 - 2) z = gd / 2 + 2; if (z > gd / 2 + 2) z = -gd / 2 - 2;
        this.rainPos[i * 3] = x; this.rainPos[i * 3 + 1] = y; this.rainPos[i * 3 + 2] = z;
      }
      (this.rainPoints.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }

    // 标记脉冲 + 朝向相机的环
    if (this.marker.visible) {
      const s = 1 + Math.sin(performance.now() * 0.006) * 0.18;
      this.marker.scale.setScalar(s);
      this.markerRing.position.copy(this.marker.position);
      this.markerRing.lookAt(this.camera.position);
      const rs = 1 + (Math.sin(performance.now() * 0.004) + 1) * 0.25;
      this.markerRing.scale.setScalar(rs);
    }
    this.renderer.render(this.scene, this.camera);
  };

  /** 同步装载模型（用于周帧切换） */
  setModelSync(g: GridDim, vox: Uint8Array, glue: Uint8Array | null, opts: ViewerModelOptions = {}): void {
    this.buildToken++;
    this.clearChunks();
    this.g = g; this.vox = vox; this.glue = glue;
    this.wet = opts.wet ?? 0;
    this.colorSalt = opts.colorSalt ?? 1;
    this.sandMaterial.roughness = 0.97 - 0.5 * this.wet;
    const coords = this.allCoords(g);
    for (const c of coords) this.rebuildChunk(c.cx, c.cy, c.cz);
  }

  /** 异步分块装载（用于作品首次打开），带进度与取消 */
  async setModelAsync(
    g: GridDim, vox: Uint8Array, glue: Uint8Array | null,
    opts: ViewerModelOptions = {},
    onProgress?: (p: number) => void,
  ): Promise<void> {
    const token = ++this.buildToken;
    this.clearChunks();
    this.g = g; this.vox = vox; this.glue = glue;
    this.wet = opts.wet ?? 0;
    this.colorSalt = opts.colorSalt ?? 1;
    this.sandMaterial.roughness = 0.97 - 0.5 * this.wet;
    const coords = this.allCoords(g);
    for (let k = 0; k < coords.length; k++) {
      if (token !== this.buildToken || this.disposed) return;
      this.rebuildChunk(coords[k].cx, coords[k].cy, coords[k].cz);
      if (k % 10 === 9) {
        onProgress?.(k / coords.length);
        await nextFrame();
      }
    }
    onProgress?.(1);
  }

  private allCoords(g: GridDim): Array<{ cx: number; cy: number; cz: number }> {
    const cx = Math.ceil(g.nx / CHUNK), cy = Math.ceil(g.ny / CHUNK), cz = Math.ceil(g.nz / CHUNK);
    const out: Array<{ cx: number; cy: number; cz: number }> = [];
    for (let y = 0; y < cy; y++) for (let z = 0; z < cz; z++) for (let x = 0; x < cx; x++) out.push({ cx: x, cy: y, cz: z });
    return out;
  }

  private chunkKey(cx: number, cy: number, cz: number): string { return `${cx},${cy},${cz}`; }

  private rebuildChunk(cx: number, cy: number, cz: number): void {
    if (!this.g || !this.vox) return;
    const key = this.chunkKey(cx, cy, cz);
    const old = this.chunkMeshes.get(key);
    if (old) {
      this.chunkGroup.remove(old);
      old.geometry.dispose();
      this.chunkMeshes.delete(key);
    }
    const data = buildChunkMesh(this.vox, this.glue, this.g, {
      chunk: { cx, cy, cz }, wet: this.wet, colorSalt: this.colorSalt,
    });
    if (!data) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.sandMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.key = key;
    this.chunkGroup.add(mesh);
    this.chunkMeshes.set(key, mesh);
  }

  private clearChunks(): void {
    for (const [, mesh] of this.chunkMeshes) {
      this.chunkGroup.remove(mesh);
      mesh.geometry.dispose();
    }
    this.chunkMeshes.clear();
  }

  /** 编辑后按改动区域重建相关 chunk（外扩 1 块，覆盖相邻块的边界面） */
  refreshRegion(min: VoxelPos, max: VoxelPos): void {
    if (!this.g) return;
    const r = chunkRangeAround(this.g, min, max);
    for (let cy = Math.max(0, r.cy0 - 1); cy <= Math.min(Math.ceil(this.g.ny / CHUNK) - 1, r.cy1 + 1); cy++) {
      for (let cz = Math.max(0, r.cz0 - 1); cz <= Math.min(Math.ceil(this.g.nz / CHUNK) - 1, r.cz1 + 1); cz++) {
        for (let cx = Math.max(0, r.cx0 - 1); cx <= Math.min(Math.ceil(this.g.nx / CHUNK) - 1, r.cx1 + 1); cx++) {
          this.rebuildChunk(cx, cy, cz);
        }
      }
    }
  }

  /** 切换湿润度（周帧播放时）：重建颜色较贵，这里仅调材质粗糙度；颜色由帧重建带入 */
  setWet(wet: number): void {
    this.wet = wet;
    this.sandMaterial.roughness = 0.97 - 0.5 * wet;
  }

  /** 叠加稳定性旗标（flags 位：1 悬挑红、2 薄壁橙） */
  setFlags(flags: Uint8Array | null, g: GridDim): void {
    this.clearFlagInstances();
    if (!flags) return;
    const oh: number[] = [], th: number[] = [];
    for (let i = 0; i < flags.length; i++) {
      const f = flags[i];
      if (f & 1) oh.push(i);
      if (f & 2) th.push(i);
    }
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3(g.vs * 1.06, g.vs * 1.06, g.vs * 1.06);
    const pos = new THREE.Vector3();
    const mk = (indices: number[], color: number, xray: boolean): THREE.InstancedMesh | null => {
      if (indices.length === 0) return null;
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const mat = new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: xray ? 0.5 : 0.6,
        depthTest: !xray, depthWrite: false,
      });
      const inst = new THREE.InstancedMesh(geo, mat, indices.length);
      inst.frustumCulled = false;
      inst.renderOrder = xray ? 15 : 10;
      for (let k = 0; k < indices.length; k++) {
        const i = indices[k];
        const x = i % g.nx;
        const z = Math.floor(i / g.nx) % g.nz;
        const y = Math.floor(i / (g.nx * g.nz));
        const c = voxelCenterWorld(g, x, y, z);
        pos.set(c[0], c[1], c[2]);
        m4.compose(pos, q, s);
        inst.setMatrixAt(k, m4);
      }
      inst.instanceMatrix.needsUpdate = true;
      this.flagGroup.add(inst);
      return inst;
    };
    this.overhangInst = mk(oh, 0xff2b2b, false);
    this.thinInst = mk(th, 0xff8a1e, true);
  }

  private clearFlagInstances(): void {
    for (const inst of [this.overhangInst, this.thinInst]) {
      if (inst) {
        this.flagGroup.remove(inst);
        inst.geometry.dispose();
        (inst.material as THREE.Material).dispose();
        inst.dispose();
      }
    }
    this.overhangInst = null;
    this.thinInst = null;
  }

  setBrush(world: [number, number, number] | null, radiusM: number, color = 0x35d0ff): void {
    if (!world) { this.brushMesh.visible = false; return; }
    this.brushMesh.visible = true;
    this.brushMesh.position.set(world[0], world[1], world[2]);
    this.brushMesh.scale.setScalar(Math.max(0.02, radiusM));
    const mat = this.brushMesh.material as THREE.MeshBasicMaterial;
    mat.color.setHex(color);
    const wire = this.brushMesh.children[0] as THREE.Mesh;
    (wire.material as THREE.MeshBasicMaterial).color.setHex(color);
  }

  setMarker(world: [number, number, number] | null): void {
    if (!world) { this.marker.visible = false; this.markerRing.visible = false; return; }
    this.marker.visible = true; this.markerRing.visible = true;
    this.marker.position.set(world[0], world[1], world[2]);
  }

  /** 高亮某个高度区间（米，世界坐标 y）；color 可区分堆筑(青)/拆模(橙红) */
  setLayerBand(y0M: number | null, y1M: number | null, color = 0x35d0ff): void {
    if (y0M === null || y1M === null || !this.g) {
      this.band.visible = false; this.bandEdges.visible = false;
      return;
    }
    const w = this.g.nx * this.g.vs;
    const d = this.g.nz * this.g.vs;
    const h = Math.max(0.02, y1M - y0M);
    const cy = (y0M + y1M) / 2;
    this.band.scale.set(w * 1.02, h, d * 1.02);
    this.band.position.set(0, cy, 0);
    (this.band.material as THREE.MeshBasicMaterial).color.setHex(color);
    this.band.visible = true;
    this.bandEdges.scale.copy(this.band.scale);
    this.bandEdges.position.copy(this.band.position);
    (this.bandEdges.material as THREE.LineBasicMaterial).color.setHex(color);
    this.bandEdges.visible = true;
  }

  setRain(intensity: number, wind?: [number, number]): void {
    this.rainTarget = intensity;
    if (wind) this.rainWind = wind;
  }

  /** 把世界坐标投影到容器内像素坐标（供 HTML 标签） */
  projectToContainer(world: [number, number, number]): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(world[0], world[1], world[2]).project(this.camera);
    const rect = this.domElement.getBoundingClientRect();
    return {
      x: (v.x * 0.5 + 0.5) * rect.width,
      y: (-v.y * 0.5 + 0.5) * rect.height,
      visible: v.z < 1,
    };
  }

  pickAt(clientX: number, clientY: number): RayHit | null {
    if (!this.g || !this.vox) return null;
    const rect = this.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const o = this.raycaster.ray.origin;
    const d = this.raycaster.ray.direction;
    return raycastVoxel(this.vox, this.g, [o.x, o.y, o.z], [d.x, d.y, d.z], 400);
  }

  frameModel(): void {
    if (!this.g) return;
    const maxDim = Math.max(this.g.nx * this.g.vs, this.g.ny * this.g.vs, this.g.nz * this.g.vs);
    const ty = this.g.ny * this.g.vs * 0.42;
    this.controls.target.set(0, ty, 0);
    const dist = maxDim * 1.5;
    this.camera.position.set(dist * 0.62, ty + maxDim * 0.5, dist * 0.8);
    this.camera.near = Math.max(0.01, this.g.vs * 0.2);
    this.camera.far = maxDim * 30;
    this.camera.updateProjectionMatrix();
    const sc = this.sun.shadow.camera as THREE.OrthographicCamera;
    const b = maxDim * 0.75;
    sc.left = -b; sc.right = b; sc.top = b; sc.bottom = -b;
    sc.updateProjectionMatrix();
    this.controls.update();
  }

  focusOn(world: [number, number, number], distanceM = 3.2): void {
    const target = new THREE.Vector3(world[0], world[1], world[2]);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.controls.target.copy(target);
    this.camera.position.copy(target).addScaledVector(dir, distanceM);
    this.controls.update();
  }

  setAutoRotate(on: boolean): void { this.controls.autoRotate = on; this.controls.autoRotateSpeed = 0.8; }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.controls.dispose();
    this.clearFlagInstances();
    this.clearChunks();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) mat.dispose();
    });
    this.grainTex.dispose();
    this.renderer.dispose();
    if (this.domElement.parentElement === this.container) this.container.removeChild(this.domElement);
  }
}

export function voxelWorld(g: GridDim, p: VoxelPos): [number, number, number] {
  return voxelCenterWorld(g, p.x, p.y, p.z);
}
