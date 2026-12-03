// 页面二：造型编辑 —— three.js 视口 + 体素笔刷（堆料/雕刻/喷胶）+ 沙料参数 +
// 稀疏增量撤销重做 + OBJ 导入 + 防抖自动保存 + 跨模块导航。
import { el, icon, toast, sliderRow, confirmDialog } from '../ui/components';
import { idb } from '../data/db';
import { navigate, notifyWorksChanged } from '../app/router';
import { VoxelViewer, voxelWorld } from '../three/VoxelViewer';
import { paintSphere, paintGlue, countOccupied, worldToVoxelFloat } from '../core/voxel';
import { voxelizeObjText } from '../core/obj';
import { estimateDensity } from '../core/sand';
import { hashString } from '../core/rng';
import type { WorkRecord, VoxelPos } from '../core/types';

type Tool = 'add' | 'erase' | 'glue';

interface Delta { i: number; before: number; after: number }
interface Command { vox: Delta[]; glue: Delta[]; min: VoxelPos; max: VoxelPos; label: string }

export async function mountEditor(root: HTMLElement, workId: string): Promise<() => void | Promise<void>> {
  const loadedWork = await idb.getWork(workId);
  if (!loadedWork) {
    root.appendChild(el('div', { class: 'page' },
      el('div', { class: 'empty-state' },
        el('h2', {}, '作品不存在或已被删除'),
        el('a', { class: 'btn btn-primary', href: '#/' }, '返回作品库'),
      )));
    return () => {};
  }
  const work: WorkRecord = loadedWork;

  const page = el('div', { class: 'page editor-page' });
  root.appendChild(page);

  // ---------- 状态 ----------
  let tool: Tool = 'add';
  let radiusM = 0.18;
  let glueStrength = 0.85;
  let dirty = false;
  let disposed = false;
  let saveTimer: number | null = null;
  const undoStack: Command[] = [];
  const redoStack: Command[] = [];
  let stroke: { voxBefore: Map<number, number>; glueBefore: Map<number, number>; min: VoxelPos; max: VoxelPos } | null = null;
  let rafRefresh = 0;
  let regionDirty: { min: VoxelPos; max: VoxelPos } | null = null;
  let statsTimer: number | null = null;
  let lastHover: { x: number; y: number } | null = null;
  let lastHoverPos: [number, number, number] | null = null;

  // ---------- 布局 ----------
  const toolButtons: Record<Tool, HTMLButtonElement> = {} as Record<Tool, HTMLButtonElement>;
  const undoBtn = el('button', { class: 'btn btn-ghost btn-sm', disabled: true, onClick: () => undo() }, icon('undo', 15), '撤销') as HTMLButtonElement;
  const redoBtn = el('button', { class: 'btn btn-ghost btn-sm', disabled: true, onClick: () => redo() }, icon('redo', 15), '重做') as HTMLButtonElement;
  const saveStatus = el('span', { class: 'save-status' }, el('span', { class: 'dot dot-green' }), '已保存');
  const saveBtn = el('button', { class: 'btn btn-primary btn-sm', onClick: () => void saveNow(true) }, icon('save', 15), '保存') as HTMLButtonElement;

  const nameInput = el('input', { class: 'input', value: work.name, maxlength: 40,
    onInput: () => { work.name = nameInput.value.trim() || work.name; markDirty(); } }) as HTMLInputElement;

  const moistureSlider = sliderRow('含水率', 0, 20, 0.5, work.material.moisture, '%', (v) => {
    work.material.moisture = v; work.material.density = estimateDensity(v);
    densityLabel.textContent = `湿密度 ≈ ${work.material.density} t/m³`; markDirty();
  });
  const particleSlider = sliderRow('粒径 d50', 0.05, 1.2, 0.01, work.material.particleSize, 'mm', (v) => {
    work.material.particleSize = Math.round(v * 100) / 100; markDirty();
  });
  const glueSlider = sliderRow('加胶比例', 0, 8, 0.1, work.material.glueRatio, '%', (v) => {
    work.material.glueRatio = Math.round(v * 10) / 10; markDirty();
  });
  const densityLabel = el('div', { class: 'form-hint' }, `湿密度 ≈ ${work.material.density} t/m³（随含水率估算）`);

  const autorotateBtn = el('button', {
    class: 'btn btn-ghost btn-sm',
    onClick: () => {
      const on = autorotateBtn.classList.toggle('active');
      viewer?.setAutoRotate(on);
    },
  }, icon('refresh', 14), '自动旋转') as HTMLButtonElement;

  const brushSlider = sliderRow('笔刷半径', 0.05, 0.5, 0.01, radiusM, 'm', (v) => {
    radiusM = v; updateBrushPreview();
  });
  const glueStrengthSlider = sliderRow('喷胶强度', 0.2, 1, 0.05, glueStrength, '', (v) => { glueStrength = v; });
  glueStrengthSlider.wrap.style.display = 'none';

  const statVox = el('strong', {}, '—');
  const statCells = el('strong', {}, `${(work.grid.nx * work.grid.ny * work.grid.nz).toLocaleString()}`);
  const statGlue = el('strong', {}, '—');
  const hoverCoord = el('span', { class: 'status-coord' }, '—');

  const fileInput = el('input', { type: 'file', accept: '.obj', style: { display: 'none' },
    onChange: () => { const f = fileInput.files?.[0]; if (f) void importObj(f); fileInput.value = ''; } }) as HTMLInputElement;

  const leftPanel = el('aside', { class: 'editor-panel' },
    el('div', { class: 'panel-section' },
      el('div', { class: 'panel-title' }, '作品'),
      nameInput,
      el('div', { class: 'save-row' }, saveStatus, saveBtn),
    ),
    el('div', { class: 'panel-section' },
      el('div', { class: 'panel-title' }, '雕刻工具（快捷键 B / E / G）'),
      el('div', { class: 'tool-grid' },
        (() => {
          const defs: Array<[Tool, string, string, string]> = [
            ['add', 'plus', '堆料', '在表面添加沙体（B）'],
            ['erase', 'edit', '雕刻', '挖除体素（E）'],
            ['glue', 'brush', '喷胶', '刷选加固胶区（G）'],
          ];
          return defs.map(([t, ic, label, tip]) => {
            const btn = el('button', {
              class: `tool-btn ${t === tool ? 'active' : ''}`, title: tip,
              onClick: () => setTool(t),
            }, icon(ic, 20), el('span', {}, label));
            toolButtons[t] = btn;
            return btn;
          });
        })(),
      ),
      brushSlider.wrap,
      glueStrengthSlider.wrap,
      el('div', { class: 'btn-row' }, undoBtn, redoBtn),
    ),
    el('div', { class: 'panel-section' },
      el('div', { class: 'panel-title' }, '沙料参数（驱动抗蚀与稳定性）'),
      moistureSlider.wrap, particleSlider.wrap, glueSlider.wrap, densityLabel,
    ),
    el('div', { class: 'panel-section' },
      el('div', { class: 'panel-title' }, '模型数据'),
      el('div', { class: 'data-row' }, el('span', {}, '网格规模'), statCells),
      el('div', { class: 'data-row' }, el('span', {}, '实沙体素'), statVox),
      el('div', { class: 'data-row' }, el('span', {}, '喷胶覆盖'), statGlue),
      el('div', { class: 'btn-row wrap' },
        el('button', { class: 'btn btn-ghost btn-sm', onClick: () => fileInput.click() }, icon('upload', 14), '导入 OBJ 替换'),
        el('button', { class: 'btn btn-ghost btn-sm', onClick: () => void importSampleObj() }, icon('cube', 14), '示例 OBJ'),
        el('button', { class: 'btn btn-ghost btn-sm', onClick: () => viewer?.frameModel() }, icon('eye', 14), '复位视角'),
        autorotateBtn,
      ),
    ),
    el('div', { class: 'panel-section panel-next' },
      el('div', { class: 'panel-title' }, '下一步'),
      el('div', { class: 'next-grid' },
        nextLink('process', '堆塑工序'),
        nextLink('erosion', '风蚀推演'),
        nextLink('stability', '稳定性分析'),
        nextLink('briefing', '施工交底'),
      ),
    ),
  );

  const viewport = el('div', { class: 'editor-viewport' },
    el('div', { class: 'viewport-loading', id: 'vp-loading' },
      el('div', { class: 'loading-box' },
        el('div', { class: 'spinner' }),
        el('div', { class: 'loading-text' }, '正在构建体素网格…'),
        el('div', { class: 'progress-track' }, el('div', { class: 'progress-bar', id: 'vp-bar' })),
      ),
    ),
  );
  const statusBar = el('div', { class: 'viewport-statusbar' },
    el('span', { class: 'status-hint' }, '左键拖动：当前笔刷 · 右键拖动：旋转视角 · 滚轮：缩放 · 中键：平移'),
    hoverCoord,
  );
  const viewportWrap = el('div', { class: 'editor-view' }, viewport, statusBar);
  page.appendChild(leftPanel);
  page.appendChild(viewportWrap);
  page.appendChild(fileInput);

  function nextLink(name: string, label: string): HTMLElement {
    return el('a', { class: 'next-link', href: `#/${name}/${encodeURIComponent(workId)}` }, icon(name === 'process' ? 'process' : name === 'erosion' ? 'wind' : name === 'stability' ? 'shield' : 'doc', 15), label);
  }

  // ---------- 查看器 ----------
  const viewer = new VoxelViewer(viewport);
  viewer.domElement.classList.add('editor-canvas');
  const colorSalt = hashString(work.id) >>> 0;
  await viewer.setModelAsync(work.grid, work.vox, work.glue, { colorSalt }, (p) => {
    const bar = document.getElementById('vp-bar');
    if (bar) (bar as HTMLElement).style.width = `${Math.round(p * 100)}%`;
  });
  if (disposed) { viewer.dispose(); return () => {}; }
  viewer.frameModel();
  const loading = document.getElementById('vp-loading');
  if (loading) loading.remove();
  refreshStats();

  // ---------- 统计 ----------
  function refreshStats(): void {
    let n = 0, g = 0;
    for (let i = 0; i < work.vox.length; i++) { if (work.vox[i]) n++; if (work.glue[i] > 40) g++; }
    statVox.textContent = n.toLocaleString();
    statGlue.textContent = g.toLocaleString();
  }
  function scheduleStats(): void {
    if (statsTimer) window.clearTimeout(statsTimer);
    statsTimer = window.setTimeout(refreshStats, 250);
  }

  // ---------- 脏状态 / 自动保存 ----------
  function markDirty(): void {
    dirty = true;
    saveStatus.innerHTML = '';
    saveStatus.appendChild(el('span', { class: 'dot dot-amber' }));
    saveStatus.appendChild(document.createTextNode('有未保存修改'));
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => { void saveNow(false); }, 1500);
  }

  async function saveNow(manual: boolean): Promise<void> {
    if (saveTimer) { window.clearTimeout(saveTimer); saveTimer = null; }
    work.updatedAt = Date.now();
    try {
      await idb.putWork(work);
      dirty = false;
      saveStatus.innerHTML = '';
      saveStatus.appendChild(el('span', { class: 'dot dot-green' }));
      saveStatus.appendChild(document.createTextNode('已保存到本地库'));
      notifyWorksChanged();
      if (manual) toast('作品已保存到 IndexedDB', 'ok');
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    }
  }

  const beforeUnload = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);

  // ---------- 工具切换 ----------
  function setTool(t: Tool): void {
    tool = t;
    for (const k of Object.keys(toolButtons) as Tool[]) toolButtons[k].classList.toggle('active', k === t);
    glueStrengthSlider.wrap.style.display = t === 'glue' ? '' : 'none';
    viewer.domElement.style.cursor = 'crosshair';
    updateBrushPreview();
  }
  setTool('add');

  function updateBrushPreview(): void {
    // 预览位置由 pointermove 维护；这里只更新颜色/半径
    if (lastHover) {
      const color = tool === 'add' ? 0x35d0ff : tool === 'erase' ? 0xff4d4d : 0xffb020;
      viewer.setBrush(lastHoverPos, radiusM, color);
    }
  }

  // ---------- 指针笔刷 ----------
  let stroking = false;
  let lastCenter: { x: number; y: number; z: number } | null = null;

  function centerFromEvent(clientX: number, clientY: number): { c: VoxelPos; world: [number, number, number] } | null {
    const hit = viewer.pickAt(clientX, clientY);
    if (!hit) return null;
    let c: VoxelPos;
    if (tool === 'add') {
      c = { x: hit.voxel.x + hit.normal[0], y: hit.voxel.y + hit.normal[1], z: hit.voxel.z + hit.normal[2] };
    } else {
      c = { ...hit.voxel };
    }
    // 限制在网格内
    c.x = Math.max(0, Math.min(work.grid.nx - 1, c.x));
    c.y = Math.max(0, Math.min(work.grid.ny - 1, c.y));
    c.z = Math.max(0, Math.min(work.grid.nz - 1, c.z));
    const w = voxelWorld(work.grid, c);
    return { c, world: w };
  }

  function brushColor(): number {
    return tool === 'add' ? 0x35d0ff : tool === 'erase' ? 0xff4d4d : 0xffb020;
  }

  function updateHover(clientX: number, clientY: number): void {
    const info = centerFromEvent(clientX, clientY);
    if (info) {
      lastHoverPos = info.world;
      viewer.setBrush(info.world, radiusM, brushColor());
      hoverCoord.textContent = `体素 (${info.c.x}, ${info.c.y}, ${info.c.z})`;
    } else {
      lastHoverPos = null;
      viewer.setBrush(null, radiusM);
      hoverCoord.textContent = '—';
    }
  }

  function unionRegion(min: VoxelPos, max: VoxelPos): void {
    if (!regionDirty) regionDirty = { min: { ...min }, max: { ...max } };
    else {
      regionDirty.min.x = Math.min(regionDirty.min.x, min.x);
      regionDirty.min.y = Math.min(regionDirty.min.y, min.y);
      regionDirty.min.z = Math.min(regionDirty.min.z, min.z);
      regionDirty.max.x = Math.max(regionDirty.max.x, max.x);
      regionDirty.max.y = Math.max(regionDirty.max.y, max.y);
      regionDirty.max.z = Math.max(regionDirty.max.z, max.z);
    }
    if (!rafRefresh) {
      rafRefresh = requestAnimationFrame(() => {
        rafRefresh = 0;
        if (regionDirty && !disposed) viewer.refreshRegion(regionDirty.min, regionDirty.max);
        regionDirty = null;
      });
    }
  }

  function applyAt(c: VoxelPos): void {
    const rVox = radiusM / work.grid.vs;
    if (!stroke) return;
    const recVox = (i: number, old: number) => { if (!stroke!.voxBefore.has(i)) stroke!.voxBefore.set(i, old); };
    const recGlue = (i: number, old: number) => { if (!stroke!.glueBefore.has(i)) stroke!.glueBefore.set(i, old); };
    let res;
    if (tool === 'add') res = paintSphere(work.vox, work.grid, c.x, c.y, c.z, rVox, 1, recVox);
    else if (tool === 'erase') res = paintSphere(work.vox, work.grid, c.x, c.y, c.z, rVox, 0, recVox);
    else res = paintGlue(work.glue, work.grid, c.x, c.y, c.z, rVox, glueStrength, recGlue);
    // 扩展区域到笔刷实际范围
    unionRegion(res.min, res.max);
    if (stroke) {
      stroke.min.x = Math.min(stroke.min.x, res.min.x); stroke.min.y = Math.min(stroke.min.y, res.min.y); stroke.min.z = Math.min(stroke.min.z, res.min.z);
      stroke.max.x = Math.max(stroke.max.x, res.max.x); stroke.max.y = Math.max(stroke.max.y, res.max.y); stroke.max.z = Math.max(stroke.max.z, res.max.z);
    }
  }

  function strokeTo(clientX: number, clientY: number): void {
    const info = centerFromEvent(clientX, clientY);
    if (!info) { lastCenter = null; return; }
    const c = info.c;
    if (!lastCenter) {
      applyAt(c);
    } else {
      // 插值，避免快速拖动断笔
      const dx = c.x - lastCenter.x, dy = c.y - lastCenter.y, dz = c.z - lastCenter.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const steps = Math.max(1, Math.ceil(dist / Math.max(1, radiusM / work.grid.vs * 0.45)));
      for (let s = 1; s <= steps; s++) {
        applyAt({
          x: Math.round(lastCenter.x + (dx * s) / steps),
          y: Math.round(lastCenter.y + (dy * s) / steps),
          z: Math.round(lastCenter.z + (dz * s) / steps),
        });
      }
    }
    lastCenter = c;
    hoverCoord.textContent = `体素 (${c.x}, ${c.y}, ${c.z}) · 半径 ${(radiusM / work.grid.vs).toFixed(1)}v`;
  }

  // 捕获阶段在视口容器上拦截左键，阻止 OrbitControls 左键旋转
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    stroking = true;
    lastCenter = null;
    stroke = { voxBefore: new Map(), glueBefore: new Map(), min: { x: work.grid.nx, y: work.grid.ny, z: work.grid.nz }, max: { x: -1, y: -1, z: -1 } };
    strokeTo(e.clientX, e.clientY);
    updateHover(e.clientX, e.clientY);
    window.addEventListener('pointermove', onStrokeMove);
    window.addEventListener('pointerup', onPointerUp, { once: true });
  };

  // 拖动中：window 监听，保证快速移出画布也不断笔
  const onStrokeMove = (e: PointerEvent) => {
    lastHover = { x: e.clientX, y: e.clientY };
    strokeTo(e.clientX, e.clientY);
    updateHover(e.clientX, e.clientY);
  };

  // 悬停预览（未按键时，画布上的移动）
  const onCanvasHover = (e: PointerEvent) => {
    if (stroking) return;
    lastHover = { x: e.clientX, y: e.clientY };
    updateHover(e.clientX, e.clientY);
  };

  const onPointerUp = () => {
    stroking = false;
    window.removeEventListener('pointermove', onStrokeMove);
    if (stroke) {
      const cmd: Command = { vox: [], glue: [], min: stroke.min, max: stroke.max, label: tool };
      stroke.voxBefore.forEach((before, i) => cmd.vox.push({ i, before, after: work.vox[i] }));
      stroke.glueBefore.forEach((before, i) => cmd.glue.push({ i, before, after: work.glue[i] }));
      if (cmd.vox.length || cmd.glue.length) {
        undoStack.push(cmd);
        if (undoStack.length > 40) undoStack.shift();
        redoStack.length = 0;
        updateHistoryButtons();
        markDirty();
        scheduleStats();
      }
      stroke = null;
    }
  };

  viewport.addEventListener('pointerdown', onPointerDown, true);
  viewer.domElement.addEventListener('pointermove', onCanvasHover);
  viewer.domElement.addEventListener('pointerleave', () => viewer.setBrush(null, radiusM));

  function updateHistoryButtons(): void {
    undoBtn.disabled = undoStack.length === 0;
    redoBtn.disabled = redoStack.length === 0;
  }

  function applyCommand(cmd: Command, forward: boolean): void {
    for (const d of cmd.vox) work.vox[d.i] = forward ? d.after : d.before;
    for (const d of cmd.glue) work.glue[d.i] = forward ? d.after : d.before;
    viewer.refreshRegion(cmd.min, cmd.max);
    scheduleStats();
    markDirty();
  }

  function undo(): void {
    const cmd = undoStack.pop();
    if (!cmd) return;
    applyCommand(cmd, false);
    redoStack.push(cmd);
    updateHistoryButtons();
    toast('已撤销一笔', 'info', 1200);
  }
  function redo(): void {
    const cmd = redoStack.pop();
    if (!cmd) return;
    applyCommand(cmd, true);
    undoStack.push(cmd);
    updateHistoryButtons();
    toast('已重做', 'info', 1200);
  }

  // ---------- 键盘快捷键 ----------
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void saveNow(true); return; }
    if (typing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (e.key === 'b' || e.key === 'B') setTool('add');
    else if (e.key === 'e' || e.key === 'E') setTool('erase');
    else if (e.key === 'g' || e.key === 'G') setTool('glue');
  };
  window.addEventListener('keydown', onKey);

  // ---------- OBJ 导入 ----------
  async function replaceWithObjText(text: string, label: string): Promise<void> {
    const ok = await confirmDialog(`将用 OBJ 体素化结果替换当前「${work.name}」的全部体素与喷胶场（当前编辑历史将清空，已保存的旧版本可在作品库副本中保留）。继续？`, '导入 OBJ 替换');
    if (!ok) return;
    const nv = voxelizeObjText(text, work.grid);
    if (countOccupied(nv) < 100) { toast('OBJ 体素化结果为空', 'err'); return; }
    work.vox = nv;
    work.glue = new Uint8Array(work.grid.nx * work.grid.ny * work.grid.nz);
    undoStack.length = 0; redoStack.length = 0; updateHistoryButtons();
    await viewer.setModelAsync(work.grid, work.vox, work.glue, { colorSalt }, () => {});
    viewer.frameModel();
    refreshStats();
    markDirty();
    toast(`OBJ「${label}」已体素化并替换模型`, 'ok');
  }

  async function importObj(f: File): Promise<void> {
    try {
      const text = await f.text();
      await replaceWithObjText(text, f.name);
    } catch (e) { toast(`OBJ 导入失败：${e instanceof Error ? e.message : String(e)}`, 'err'); }
  }
  async function importSampleObj(): Promise<void> {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}samples/obelisk.obj`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      await replaceWithObjText(text, 'obelisk.obj 示例方尖碑');
    } catch (e) { toast(`示例 OBJ 加载失败：${e instanceof Error ? e.message : String(e)}`, 'err'); }
  }

  // ---------- 清理（路由切换）：最终保存 ----------
  return async () => {
    disposed = true;
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('beforeunload', beforeUnload);
    window.removeEventListener('pointermove', onStrokeMove);
    if (rafRefresh) cancelAnimationFrame(rafRefresh);
    if (statsTimer) window.clearTimeout(statsTimer);
    if (saveTimer) window.clearTimeout(saveTimer);
    viewport.removeEventListener('pointerdown', onPointerDown, true);
    viewer.dispose();
    if (dirty) {
      work.updatedAt = Date.now();
      try { await idb.putWork(work); notifyWorksChanged(); } catch { /* 忽略退出时保存失败 */ }
    }
  };
}

// 避免未使用告警（worldToVoxelFloat 预留给后续世界坐标笔刷）
void worldToVoxelFloat;
