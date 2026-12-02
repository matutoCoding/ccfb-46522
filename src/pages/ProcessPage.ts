/**
 * 堆塑工序页（需求③⑥）：
 *  Worker 稳定性分析 -> buildProcessPlan 生成分层 / 工序 / 模板拆除顺序 / 喷胶分区；
 *  视口支持分层高亮回放与胶层着色；右侧为工序时间线、拆模顺序台账（可勾选）、
 *  喷胶分区；可直接进入交底导出。
 */
import { h, toast, badge, formatNumber } from '../ui/dom';
import { app, type WorkSession } from '../app/context';
import { navigate } from '../app/router';
import { compute } from '../app/computeClient';
import { VoxelViewer } from '../three/Viewer';
import { buildProcessPlan, type ProcessPlan, type FormworkItem } from '../core/processPlan';
import type { StabilityReport } from '../core/stability';
import { GRID_N as N, CELLS } from '../core/grid';
import type { ColorMode } from '../core/types';

type Tab = 'steps' | 'removal' | 'glue';

export function mountProcess(root: HTMLElement, workId: string): () => void {
  root.classList.add('page-process');
  root.innerHTML = '<div class="page-loading"><div class="spinner"></div><p>正在生成分层工序与拆模顺序…</p></div>';

  let disposed = false;
  let viewer: VoxelViewer | null = null;
  let session: WorkSession | null = null;
  let plan: ProcessPlan | null = null;
  let report: StabilityReport | null = null;
  let layerIdx = 0;
  let playTimer = 0;
  let colorMode: ColorMode = 'normal';
  let tab: Tab = 'steps';
  const checked = new Set<string>();
  try {
    const raw = localStorage.getItem(`process-check-${workId}`);
    if (raw) (JSON.parse(raw) as string[]).forEach((id) => checked.add(id));
  } catch { /* ignore */ }

  const viewerHost = h('div', { class: 'viewer-host process-viewer-host' });
  const layerScrub = h('input', { class: 'range layer-scrub', attrs: { type: 'range', min: '0', max: '0', value: '0' } }) as HTMLInputElement;
  const layerLabel = h('div', { class: 'layer-label', text: '' });
  const playLayerBtn = h('button', { class: 'btn btn-sm btn-secondary', text: '▶ 逐层播放' }) as HTMLButtonElement;
  const modeSeg = h('div', { class: 'seg-group' },
    segMode('normal', '工序外形'), segMode('glue', '喷胶分区'));

  const viewerCard = h('section', { class: 'card process-viewer-card' },
    h('div', { class: 'card-head' }, h('h2', { text: '分层堆塑预览（黄色为当前夯实层）' }), modeSeg),
    viewerHost,
    h('div', { class: 'layer-controls' }, playLayerBtn, layerScrub, layerLabel),
  );

  const sideHost = h('div', { class: 'process-side' });
  const sideCard = h('aside', { class: 'card process-side-card' }, sideHost);

  const summaryBar = h('div', { class: 'process-summary' });
  const topBar = h('div', { class: 'page-action-bar' },
    h('button', { class: 'btn btn-primary', text: '📄 导出施工交底', on: { click: () => navigate({ name: 'briefing', id: workId }) } }),
    h('button', { class: 'btn btn-secondary', text: '查看稳定性报告', on: { click: () => navigate({ name: 'stability', id: workId }) } }),
    h('button', { class: 'btn btn-ghost', text: '去编辑器调整', on: { click: () => navigate({ name: 'edit', id: workId }) } }),
  );

  const layout = h('div', { class: 'process-layout' }, topBar, summaryBar, h('div', { class: 'process-grid' }, viewerCard, sideCard));
  root.innerHTML = '';
  root.appendChild(layout);

  function segMode(id: ColorMode, label: string): HTMLButtonElement {
    return h('button', {
      class: `seg-btn ${id === colorMode ? 'active' : ''}`, text: label,
      on: { click: () => { colorMode = id; [...modeSeg.children].forEach((b) => b.classList.toggle('active', (b as HTMLElement).textContent === label)); viewer?.setColorMode(colorMode); } },
    }) as HTMLButtonElement;
  }

  void app.openWork(workId).then(async (s) => {
    if (disposed) return;
    session = s;
    viewer = new VoxelViewer(viewerHost);
    viewer.setOrbitEnabled(true);
    viewer.setSource(s.field, colorMode, s.material.sandColor);
    viewer.frameBounds(s.field.bounds());

    try {
      report = await compute.analyze(s.field, s.material);
      if (disposed) return;
      plan = buildProcessPlan(s.field, s.material, report);
      renderSummary();
      renderSide();
      setupLayerScrub();
      applyLayer();
    } catch (e) {
      sideHost.innerHTML = '';
      sideHost.appendChild(h('div', { class: 'empty-inline', text: `工序生成失败：${String(e)}` }));
    }

    layerScrub.addEventListener('input', () => { layerIdx = Number(layerScrub.value); applyLayer(); });
    playLayerBtn.addEventListener('click', toggleLayerPlay);
  }).catch((e) => {
    root.innerHTML = '';
    root.appendChild(h('div', { class: 'empty-state' }, h('h3', { text: '加载失败' }), h('p', { text: String(e) }), h('button', { class: 'btn btn-primary', text: '返回作品库', on: { click: () => navigate({ name: 'library' }) } })));
  });

  function renderSummary(): void {
    if (!plan) return;
    summaryBar.innerHTML = '';
    summaryBar.append(
      summaryCard('夯实分层', `${plan.layers.length} 层`, `每层 ${plan.liftHeightM.toFixed(2)}m`),
      summaryCard('沙料总量', `${plan.totalSandTons.toFixed(1)} 吨`, '按 1.6t/m³ 估算'),
      summaryCard('工序步骤', `${plan.steps.length} 步`, `约 ${plan.totalEstimatedHours} 工时`),
      summaryCard('模板/支撑', `${plan.formworks.length} 件`, `拆除顺序已生成`),
      summaryCard('喷胶面积', `${plan.glueSurfaceAreaM2.toFixed(1)} m²`, `${plan.glueZones.length} 个刷选区块`),
      summaryCard('稳定评分', String(report?.score ?? '-'), report && report.score >= 80 ? '良好' : '需关注', (report?.score ?? 100) >= 80 ? 'green' : 'orange'),
    );
  }

  function setupLayerScrub(): void {
    if (!plan) return;
    layerScrub.max = String(plan.layers.length - 1);
    layerScrub.value = '0';
  }

  function applyLayer(): void {
    if (!plan || !session || !viewer) return;
    const ly = plan.layers[layerIdx];
    if (!ly) return;
    const mask = new Uint8Array(CELLS);
    for (let y = ly.y0; y <= ly.y1; y++) {
      for (let z = 0; z < N; z++) {
        const base = 1 + 130 * (y + 1 + 130 * (z + 1));
        for (let x = 0; x < N; x++) {
          const i = base + x;
          if (session.field.occ[i] === 1) mask[i] = 1;
        }
      }
    }
    viewer.setHighlightMask(mask);
    layerLabel.innerHTML = `第 ${ly.index + 1}/${plan.layers.length} 层 · y ${ly.y0}-${ly.y1} · ${ly.solidVox.toLocaleString()} 体素 · ${ly.volumeM3.toFixed(2)}m³ · 夯实 ${ly.compactPasses} 遍`;
  }

  function toggleLayerPlay(): void {
    if (playTimer) { stopLayerPlay(); return; }
    playLayerBtn.textContent = '⏸ 暂停';
    playTimer = window.setInterval(() => {
      if (!plan) return;
      layerIdx = (layerIdx + 1) % plan.layers.length;
      layerScrub.value = String(layerIdx);
      applyLayer();
    }, 650);
  }
  function stopLayerPlay(): void {
    if (playTimer) { window.clearInterval(playTimer); playTimer = 0; }
    playLayerBtn.textContent = '▶ 逐层播放';
  }

  // ---- 右侧选项卡 ----
  function renderSide(): void {
    if (!plan) return;
    sideHost.innerHTML = '';
    const tabBar = h('div', { class: 'tab-bar' },
      tabBtn('steps', `工序时间线 (${plan.steps.length})`),
      tabBtn('removal', `拆模顺序 (${plan.removalSequence.length})`),
      tabBtn('glue', `喷胶分区 (${plan.glueZones.length})`),
    );
    const tabBody = h('div', { class: 'tab-body' });
    sideHost.append(tabBar, tabBody);
    renderTabBody(tabBody);
  }

  function tabBtn(t: Tab, label: string): HTMLButtonElement {
    return h('button', {
      class: `tab-btn ${tab === t ? 'active' : ''}`, text: label,
      on: { click: () => { tab = t; renderSide(); } },
    }) as HTMLButtonElement;
  }

  function renderTabBody(body: HTMLElement): void {
    if (!plan) return;
    if (tab === 'steps') {
      const timeline = h('div', { class: 'timeline' });
      let lastPhase = '';
      for (const st of plan.steps) {
        if (st.phase !== lastPhase) {
          timeline.appendChild(h('div', { class: 'timeline-phase', text: `◆ ${st.phase}` }));
          lastPhase = st.phase;
        }
        timeline.appendChild(h('div', { class: `timeline-item phase-${st.phase}` },
          h('div', { class: 'timeline-dot' }),
          h('div', { class: 'timeline-content' },
            h('div', { class: 'timeline-title' }, h('span', { class: 'step-order', text: `${st.order}` }), h('strong', { text: st.title }), h('span', { class: 'duration', text: `${st.durationMin}min` })),
            h('p', { text: st.detail }),
          ),
        ));
      }
      body.appendChild(timeline);
    } else if (tab === 'removal') {
      body.appendChild(h('p', { class: 'tab-note', text: '拆除原则：后支先拆、先非承重后承重；分层侧模自上而下周转，薄壁夹具次之，拱架与悬挑支撑在喷胶固化 24h 且天气窗口满足后最后对称卸落。勾选可记录现场执行。' }));
      const list = h('div', { class: 'removal-list' });
      plan.removalSequence.forEach((f, i) => list.appendChild(removalRow(f, i)));
      body.appendChild(list);
      body.appendChild(h('div', { class: 'removal-progress' },
        h('div', { class: 'progress-bar' }, h('div', {
          class: 'progress-fill',
          style: { width: `${(checked.size / Math.max(1, plan.removalSequence.length)) * 100}%` },
        })),
        h('span', { text: `已完成 ${checked.size}/${plan.removalSequence.length}` }),
      ));
    } else {
      if (plan.glueZones.length === 0) {
        body.appendChild(h('div', { class: 'empty-inline', text: '当前没有刷胶区域。回到编辑器选择「喷胶刷选」工具，在悬挑、薄壁与迎风面拖拽刷选后，本页会生成区块统计。' }));
      } else {
        const tableWrap = h('div', { class: 'table-wrap' });
        const table = h('table', { class: 'data-table' });
        table.appendChild(h('thead', {}, h('tr', {}, h('th', { text: '区块' }), h('th', { text: '位置网格' }), h('th', { text: '体素' }), h('th', { text: '面积m²' }), h('th', { text: '胶强' }))));
        const tb = h('tbody');
        for (const z of plan.glueZones) {
          tb.appendChild(h('tr', {},
            h('td', { text: z.id }),
            h('td', { text: `(${z.blockX},${z.blockY},${z.blockZ})` }),
            h('td', { text: formatNumber(z.voxelCount) }),
            h('td', { text: z.surfaceAreaM2.toFixed(2) }),
            h('td', {}, h('div', { class: 'glue-strength' }, h('div', { class: 'glue-strength-bar', style: { width: `${Math.round(z.avgStrength * 100)}%` } }), h('span', { text: `${(z.avgStrength * 100).toFixed(0)}%` }))),
          ));
        }
        table.appendChild(tb);
        tableWrap.appendChild(table);
        body.appendChild(tableWrap);
        body.appendChild(h('p', { class: 'tab-note', text: `合计刷胶表面约 ${plan.glueSurfaceAreaM2.toFixed(1)} m²；建议两遍喷涂（渗透 + 成膜），每遍间隔 ≥30 分钟。` }));
      }
      body.appendChild(h('button', { class: 'btn btn-secondary block', text: '去编辑器刷胶', on: { click: () => navigate({ name: 'edit', id: workId }) } }));
    }
  }

  function removalRow(f: FormworkItem, index: number): HTMLElement {
    const done = checked.has(f.id);
    const kindTone = f.kind === '悬挑支撑' || f.kind === '拱架模板' ? 'red' : f.kind === '薄壁夹具' ? 'orange' : 'blue';
    const row = h('label', { class: `removal-row ${done ? 'done' : ''}` },
      h('input', {
        attrs: { type: 'checkbox' },
        ...(done ? { checked: true } : {}),
        on: {
          change: (e) => {
            const on = (e.target as HTMLInputElement).checked;
            if (on) checked.add(f.id); else checked.delete(f.id);
            try { localStorage.setItem(`process-check-${workId}`, JSON.stringify([...checked])); } catch { /* ignore */ }
            row.classList.toggle('done', on);
            renderSide();
            toast(on ? `已记录：${f.id} 拆除完成` : `已取消勾选：${f.id}`, 'info', 1600);
          },
        },
      }) as HTMLInputElement,
      h('div', { class: 'removal-main' },
        h('div', { class: 'removal-title' },
          h('span', { class: 'remove-order-no', text: String(index + 1) }),
          h('code', { text: f.id }),
          h('strong', { text: f.name }),
          badge(f.kind, kindTone),
        ),
        h('div', { class: 'removal-loc', text: `位置：${f.location}` }),
        h('div', { class: 'removal-rule', text: `拆除规则：${f.removeRule}` }),
      ),
    );
    return row;
  }

  return () => {
    disposed = true;
    stopLayerPlay();
    viewer?.dispose();
  };
}

function summaryCard(label: string, value: string, sub: string, tone: '' | 'green' | 'orange' = ''): HTMLElement {
  return h('div', { class: `summary-card ${tone ? `tone-${tone}` : ''}` },
    h('div', { class: 'summary-label', text: label }),
    h('div', { class: 'summary-value', text: value }),
    h('div', { class: 'summary-sub', text: sub }),
  );
}
