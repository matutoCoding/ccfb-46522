/**
 * 造型编辑页：三栏工作台。
 * 左：工具 / 笔刷 / 着色与叠加开关；中：three.js 视口（笔刷 DDA 拾取）；
 * 右：沙料配合参数、结构速览、保存与导出。重分析走 Worker，编辑只重建脏块。
 */
import { h, toast, sliderRow, statCard, badge, debounce, downloadText } from '../ui/dom';
import { app, type WorkSession } from '../app/context';
import { navigate } from '../app/router';
import { compute } from '../app/computeClient';
import { VoxelViewer, type PickHit } from '../three/Viewer';
import { applyBrush, TOOL_META, type BrushTool } from '../core/brushes';
import { analyzeStability, type StabilityReport } from '../core/stability';
import { fieldToObj } from '../core/obj';
import { voxelCenterWorld } from '../core/grid';
import type { ColorMode } from '../core/types';

export function mountEditor(root: HTMLElement, workId: string): () => void {
  root.classList.add('page-editor');
  root.innerHTML = '<div class="page-loading"><div class="spinner"></div><p>正在载入作品与体素网格…</p></div>';

  let disposed = false;
  let viewer: VoxelViewer | null = null;
  let session: WorkSession | null = null;
  let report: StabilityReport | null = null;

  let tool: BrushTool = 'add';
  let brushRadius = 4;
  let colorMode: ColorMode = 'normal';
  let showRisk = true;
  let showMarkers = true;
  let analyzing = false;

  let stroking = false;
  let paintRaf = 0;
  let cursorRaf = 0;
  let pendingHit: PickHit | null = null;
  let hoverHit: PickHit | null = null;
  const timers: number[] = [];

  const analysisStatus = h('div', { class: 'analysis-status', text: '尚未分析' });
  const saveState = h('span', { class: 'save-state', text: '已加载' });
  const structurePanel = h('div', { class: 'structure-panel' });
  const materialPanel = h('div', { class: 'material-panel' });
  const toolPanelBody = h('div', { class: 'tool-list' });
  const brushSettings = h('div', { class: 'brush-settings' });
  const viewOverlayBar = h('div', { class: 'viewport-topbar' });
  const hintChip = h('div', { class: 'hint-chip', text: TOOL_META.find((t) => t.id === tool)?.hint ?? '' });

  // ---- 显示开关（须在布局骨架构建前创建） ----
  const riskSwitch = makeSwitch('风险标红（悬挑/薄壁）', true, (on) => {
    showRisk = on;
    applyRiskOverlay();
  });
  const markerSwitch = makeSwitch('定位标记', true, (on) => {
    showMarkers = on;
    if (on && report) viewer?.setMarkers(report.segments.map((s) => ({ x: s.tip.x, y: s.tip.y, z: s.tip.z, level: s.risk ? (s.lengthM > s.allowM * 1.6 ? 'high' : 'medium') : 'low' })));
    else viewer?.setMarkers([]);
  });
  const modeSeg = h('div', { class: 'seg-group' });
  const modes: Array<{ id: ColorMode; label: string }> = [
    { id: 'normal', label: '真实质感' },
    { id: 'glue', label: '胶层分布' },
    { id: 'wet', label: '含水分布' },
  ];
  const modeBtns = new Map<ColorMode, HTMLButtonElement>();
  for (const m of modes) {
    const b = h('button', {
      class: `seg-btn ${m.id === colorMode ? 'active' : ''}`, text: m.label,
      on: {
        click: () => {
          colorMode = m.id;
          for (const [id, bb] of modeBtns) bb.classList.toggle('active', id === colorMode);
          viewer?.setColorMode(colorMode);
        },
      },
    }) as HTMLButtonElement;
    modeBtns.set(m.id, b);
    modeSeg.appendChild(b);
  }
  const displayBlock = h('div', {},
    riskSwitch,
    markerSwitch,
    h('div', { class: 'form-label mt', text: '着色模式' }),
    modeSeg,
  );

  // ---- 布局骨架 ----
  const leftPanel = h('aside', { class: 'panel tool-panel' },
    h('div', { class: 'panel-title', text: '雕刻工具' }),
    toolPanelBody,
    h('div', { class: 'panel-title mt', text: '笔刷' }),
    brushSettings,
    h('div', { class: 'panel-title mt', text: '显示' }),
    displayBlock,
    h('div', { class: 'panel-title mt', text: '结构分析' }),
    h('button', { class: 'btn btn-secondary block', text: '立即重新分析（Worker）', on: { click: () => void runAnalysis() } }),
    analysisStatus,
    h('div', { class: 'panel-title mt', text: '数据' }),
    h('button', { class: 'btn btn-ghost block', text: '导出 OBJ 模型', on: { click: () => exportObj() } }),
  );

  const viewerHost = h('div', { class: 'viewer-host' });
  const viewportCard = h('div', { class: 'viewport-card' },
    viewerHost,
    h('div', { class: 'viewport-overlay' }, viewOverlayBar, hintChip),
    h('div', { class: 'viewport-bottom-hint', html: '左键笔刷 · 右键旋转 · 滚轮缩放 · 触屏单指雕刻 / 双指视角' }),
  );

  const rightPanel = h('aside', { class: 'panel side-panel' },
    h('div', { class: 'panel-title', text: '沙料配合（需求②）' }),
    materialPanel,
    h('div', { class: 'panel-title mt', text: '稳定性速览' }),
    structurePanel,
    h('div', { class: 'panel-actions' },
      h('button', { class: 'btn btn-primary block', text: '💾 保存作品', on: { click: () => void saveNow(true) } }),
      saveState,
      h('button', { class: 'btn btn-secondary block', text: '前往风蚀推演 →', on: { click: () => navigate({ name: 'sim', id: workId }) } }),
      h('button', { class: 'btn btn-ghost block', text: '查看完整稳定性报告', on: { click: () => navigate({ name: 'stability', id: workId }) } }),
    ),
  );

  const layout = h('div', { class: 'editor-layout' }, leftPanel, viewportCard, rightPanel);
  root.innerHTML = '';
  root.appendChild(layout);

  // 顶栏浮层按钮
  viewOverlayBar.appendChild(
    h('button', { class: 'btn btn-sm btn-light', text: '💾 保存', on: { click: () => void saveNow(true) } }),
  );
  viewOverlayBar.appendChild(
    h('button', { class: 'btn btn-sm btn-primary', text: '风蚀推演 →', on: { click: () => navigate({ name: 'sim', id: workId }) } }),
  );

  // ---- 工具按钮 ----
  const toolButtons = new Map<BrushTool, HTMLButtonElement>();
  for (const meta of TOOL_META) {
    const btn = h('button', {
      class: `tool-btn ${meta.id === tool ? 'active' : ''}`,
      attrs: { type: 'button' },
      on: {
        click: () => {
          tool = meta.id;
          for (const [id, b] of toolButtons) b.classList.toggle('active', id === tool);
          hintChip.textContent = meta.hint;
          viewer?.setOrbitEnabled(tool === 'orbit');
          if (tool === 'orbit') viewer?.setBrushCursor(null, brushRadius);
          else viewer?.setBrushCursor(hoverHit ? { x: hoverHit.x, y: hoverHit.y, z: hoverHit.z } : null, brushRadius, meta.color);
        },
      },
    }, h('span', { class: 'tool-icon', text: meta.icon }), h('span', { class: 'tool-label', text: meta.label })) as HTMLButtonElement;
    toolButtons.set(meta.id, btn);
    toolPanelBody.appendChild(btn);
  }

  // ---- 笔刷大小 ----
  const sizeRow = sliderRow('半径（体素）', 1, 14, 1, brushRadius, (v) => {
    brushRadius = Math.round(v);
    const meta = TOOL_META.find((t) => t.id === tool)!;
    viewer?.setBrushCursor(hoverHit ? { x: hoverHit.x, y: hoverHit.y, z: hoverHit.z } : null, brushRadius, meta.color);
  }, (v) => `${Math.round(v)} · 直径 ${(Math.round(v) * 2 * 0.06).toFixed(2)}m`);
  brushSettings.appendChild(sizeRow.row);

  // ---- 装载作品 ----
  void app.openWork(workId).then((s) => {
    if (disposed) return;
    session = s;
    saveState.textContent = s.dirty ? '有未保存改动' : `已保存 ${new Date(s.lastSavedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;

    viewer = new VoxelViewer(viewerHost);
    viewer.setSource(s.field, colorMode, s.material.sandColor);
    const b = s.field.bounds();
    viewer.frameBounds(b);
    viewer.setOrbitEnabled(false);

    bindPointer(viewer);
    buildMaterialPanel(s);
    void runAnalysis();
  }).catch((e) => {
    root.innerHTML = '';
    root.appendChild(h('div', { class: 'empty-state' }, h('h3', { text: '作品加载失败' }), h('p', { text: String(e) }), h('button', { class: 'btn btn-primary', text: '返回作品库', on: { click: () => navigate({ name: 'library' }) } })));
  });

  // ---- 材质面板 ----
  function buildMaterialPanel(s: WorkSession): void {
    materialPanel.innerHTML = '';
    const m = s.material;
    const moisture = sliderRow('含水率 %', 0, 12, 0.1, m.moisturePct, (v) => {
      m.moisturePct = Math.round(v * 10) / 10; markDirty(); scheduleAnalysis();
    }, (v) => `${v.toFixed(1)}%`);
    const grain = sliderRow('粒径 mm', 0.05, 1.0, 0.01, m.grainMm, (v) => {
      m.grainMm = Math.round(v * 100) / 100; markDirty(); scheduleAnalysis();
    }, (v) => `${v.toFixed(2)} mm`);
    const glue = sliderRow('加胶比例 %', 0, 8, 0.1, m.gluePct, (v) => {
      m.gluePct = Math.round(v * 10) / 10; markDirty(); scheduleAnalysis();
    }, (v) => `${v.toFixed(1)}%`);
    const comp = sliderRow('夯实度', 0.6, 1, 0.01, m.compaction, (v) => {
      m.compaction = Math.round(v * 100) / 100; markDirty(); scheduleAnalysis();
    }, (v) => `${(v * 100).toFixed(0)}%`);
    const colorInput = h('input', {
      attrs: { type: 'color', value: m.sandColor },
      class: 'color-input',
      on: {
        input: () => {
          m.sandColor = (colorInput as HTMLInputElement).value;
          markDirty();
          debounceColor();
        },
      },
    }) as HTMLInputElement;
    const colorRow = h('div', { class: 'color-row' }, h('span', { class: 'slider-label', text: '沙面颜色' }), colorInput, h('span', { class: 'color-hex', text: m.sandColor }));
    materialPanel.append(moisture.row, grain.row, glue.row, comp.row, colorRow);
  }

  const debounceColor = debounce(() => viewer?.setSandColor(session?.material.sandColor ?? '#d8b37a'), 180);
  const scheduleAnalysis = debounce(() => void runAnalysis(), 1100);
  const scheduleAutosave = debounce(() => { void autosave(); }, 4000);

  function markDirty(): void {
    if (!session) return;
    session.dirty = true;
    saveState.textContent = '● 有未保存改动';
    scheduleAutosave();
  }

  async function autosave(): Promise<void> {
    if (!session || !session.dirty) return;
    try {
      await app.saveSession(session, false);
      saveState.textContent = `已自动保存 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    } catch (e) {
      console.warn('自动保存失败', e);
    }
  }

  async function saveNow(withThumb: boolean): Promise<void> {
    if (!session) return;
    saveState.textContent = '正在保存…';
    try {
      await app.saveSession(session, withThumb);
      saveState.textContent = `已保存 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
      toast('作品已写入 IndexedDB', 'success');
    } catch (e) {
      saveState.textContent = '保存失败';
      toast(`保存失败：${String(e)}`, 'error');
    }
  }

  function exportObj(): void {
    if (!session) return;
    try {
      const obj = fieldToObj(session.field, session.name);
      const safe = session.name.replace(/[^\w一-龥-]+/g, '_').slice(0, 40);
      downloadText(`${safe}.obj`, obj, 'model/obj');
      toast('OBJ 已导出（暴露面网格，米制）', 'success');
    } catch (e) {
      toast(`导出失败：${String(e)}`, 'error');
    }
  }

  // ---- 指针交互 ----
  function bindPointer(v: VoxelViewer): void {
    const canvas = v.domElement;
    const hitAt = (e: PointerEvent): PickHit | null => {
      if (!session) return null;
      return v.pickVoxel(e.clientX, e.clientY, session.field);
    };
    const updateCursor = (): void => {
      cursorRaf = 0;
      const meta = TOOL_META.find((t) => t.id === tool)!;
      if (tool === 'orbit') { v.setBrushCursor(null, brushRadius); return; }
      v.setBrushCursor(hoverHit ? { x: hoverHit.x, y: hoverHit.y, z: hoverHit.z } : null, brushRadius, meta.color);
    };
    const queueCursor = (): void => {
      if (!cursorRaf) cursorRaf = requestAnimationFrame(updateCursor);
    };
    const doPaint = (): void => {
      paintRaf = 0;
      if (!session || !viewer || !pendingHit || tool === 'orbit') return;
      const res = applyBrush(session.field, pendingHit.x, pendingHit.y, pendingHit.z, brushRadius, tool, 1);
      if (res.keys.length) viewer.rebuildKeys(res.keys);
      if (res.count > 0) markDirty();
    };
    const queuePaint = (hit: PickHit): void => {
      pendingHit = hit;
      if (!paintRaf) paintRaf = requestAnimationFrame(doPaint);
    };

    const onDown = (e: PointerEvent): void => {
      if (tool === 'orbit') return;
      if (e.button !== 0) return; // 右键交给 OrbitControls 旋转
      e.preventDefault();
      stroking = true;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* noop */ }
      const hit = hitAt(e);
      if (hit) { hoverHit = hit; pendingHit = hit; doPaint(); }
    };
    const onMove = (e: PointerEvent): void => {
      const hit = hitAt(e);
      hoverHit = hit;
      if (stroking && (e.buttons & 1) && tool !== 'orbit') {
        if (hit) queuePaint(hit);
      } else {
        queueCursor();
      }
    };
    const onUp = (e: PointerEvent): void => {
      if (!stroking) return;
      stroking = false;
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* noop */ }
      scheduleAnalysis();
      scheduleAutosave();
      void e;
    };
    const onContext = (e: Event): void => e.preventDefault();

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('contextmenu', onContext);
    timers.push(window.setTimeout(() => {}, 0)); // 占位（保持 timers 模式一致）
    (v as unknown as { _editorCleanup?: () => void })._editorCleanup = () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('contextmenu', onContext);
    };
    (window as unknown as { __editorDebug?: unknown }).__editorDebug = {
      pick: (cx: number, cy: number) => v.pickVoxel(cx, cy, session!.field),
      rect: () => {
        const r = canvas.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      },
    };
  }

  // ---- 分析 ----
  async function runAnalysis(): Promise<void> {
    if (!session || analyzing) return;
    analyzing = true;
    analysisStatus.textContent = '分析中（Worker 线扫描）…';
    try {
      const rep = await compute.analyze(session.field, session.material);
      if (disposed) return;
      report = rep;
      applyRiskOverlay();
      if (showMarkers) {
        viewer?.setMarkers(rep.segments.map((s) => ({
          x: s.tip.x, y: s.tip.y, z: s.tip.z,
          level: s.risk ? (s.lengthM > s.allowM * 1.6 ? 'high' : 'medium') : 'low',
        })));
      }
      analysisStatus.innerHTML = `完成 · 评分 <b class="score-inline">${rep.score}</b> · ${rep.analysisMs}ms`;
      renderStructure(rep);
    } catch (e) {
      analysisStatus.textContent = '分析失败';
      toast(`稳定性分析失败：${String(e)}`, 'error');
    } finally {
      analyzing = false;
    }
  }

  function applyRiskOverlay(): void {
    if (!viewer) return;
    viewer.setRiskMask(showRisk && report ? report.riskMask : null);
  }

  function renderStructure(rep: StabilityReport): void {
    structurePanel.innerHTML = '';
    const tone = rep.score >= 80 ? 'green' : rep.score >= 60 ? 'orange' : 'red';
    structurePanel.appendChild(statCard('稳定评分', String(rep.score), `${rep.risks.length} 条风险提示`, tone));
    const grid = h('div', { class: 'stat-grid-2' },
      statCard('最大悬挑', `${rep.maxCantileverM.toFixed(2)}m`, rep.riskySegmentCount ? `${rep.riskySegmentCount} 处超限段` : '未超限', rep.maxCantileverM > 0.6 ? 'red' : 'green'),
      statCard('最大拱跨', `${rep.maxSpanM.toFixed(2)}m`, '需模板/拱架', 'blue'),
      statCard('薄壁体素', formatNum(rep.thinVoxelCount), `最小壁厚 ${rep.minThicknessM.toFixed(2)}m`, rep.thinVoxelCount > 0 ? 'orange' : 'green'),
      statCard('实心体素', formatNum(rep.solidCount), `表面 ${formatNum(rep.surfaceCount)}`, ''),
    );
    structurePanel.appendChild(grid);

    if (rep.segments.length > 0) {
      structurePanel.appendChild(h('div', { class: 'form-label mt', text: '主要悬挑 / 跨空段（点击定位）' }));
      const list = h('div', { class: 'seg-list' });
      for (const s of rep.segments.slice(0, 8)) {
        const w = voxelCenterWorld(s.tip.x, s.tip.y, s.tip.z);
        const row = h('button', {
          class: `seg-row ${s.risk ? 'risk' : 'ok'}`,
          on: { click: () => viewer?.focusPoint(w.wx, w.wy, w.wz, 3.2) },
        },
          h('span', { class: 'seg-kind', text: s.kind === 'cantilever' ? '悬挑' : s.kind === 'span' ? '拱跨' : '段' }),
          h('span', { class: 'seg-len', text: `${s.lengthM.toFixed(2)}m / 允 ${s.allowM.toFixed(2)}m` }),
          s.risk ? badge('超限', 'red') : badge('满足', 'green'),
        );
        list.appendChild(row);
      }
      structurePanel.appendChild(list);
    }
    structurePanel.appendChild(h('button', {
      class: 'btn btn-secondary block mt', text: '查看风险清单与处置建议 →',
      on: { click: () => navigate({ name: 'stability', id: workId }) },
    }));
  }

  function makeSwitch(label: string, initial: boolean, onChange: (on: boolean) => void): HTMLElement {
    const btn = h('button', {
      class: `switch ${initial ? 'on' : ''}`,
      attrs: { type: 'button', 'aria-pressed': String(initial) },
      on: {
        click: () => {
          const on = !btn.classList.contains('on');
          btn.classList.toggle('on', on);
          btn.setAttribute('aria-pressed', String(on));
          onChange(on);
        },
      },
    }, h('span', { class: 'switch-track' }, h('span', { class: 'switch-thumb' })), h('span', { class: 'switch-label', text: label }));
    return h('div', { class: 'switch-row' }, btn);
  }

  return () => {
    disposed = true;
    cancelAnimationFrame(paintRaf);
    cancelAnimationFrame(cursorRaf);
    timers.forEach((t) => window.clearTimeout(t));
    // 离开前尽力保存
    if (session?.dirty) void app.saveSession(session, false).catch(() => undefined);
    const cleanup = (viewer as unknown as { _editorCleanup?: () => void } | null)?._editorCleanup;
    cleanup?.();
    viewer?.dispose();
  };
}

function formatNum(n: number): string {
  return n.toLocaleString('zh-CN');
}
