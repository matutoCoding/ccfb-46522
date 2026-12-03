// 页面三：堆塑工序 —— 分层夯实计划、工序步骤、模板配置与拆除顺序，
// 右侧 3D 视口支持层带联动与“堆筑/拆模”播放演示。
import { el, icon, badge, statCard } from '../ui/components';
import { idb } from '../data/db';
import { VoxelViewer } from '../three/VoxelViewer';
import { buildProcessPlan, LIFT_M } from '../core/process';
import type { ProcessPlan, WorkRecord } from '../core/types';

export async function mountProcess(root: HTMLElement, workId: string): Promise<() => void> {
  const loadedWork = await idb.getWork(workId);
  if (!loadedWork) {
    root.appendChild(el('div', { class: 'page' }, el('div', { class: 'empty-state' }, el('h2', {}, '作品不存在'), el('a', { class: 'btn btn-primary', href: '#/' }, '返回作品库'))));
    return () => {};
  }
  const work: WorkRecord = loadedWork;
  const plan = buildProcessPlan(work);
  let timer: number | null = null;
  let playing: 'build' | 'strip' | null = null;
  let layerCursor = 0;

  const page = el('div', { class: 'page page-process' });
  root.appendChild(page);

  const header = el('div', { class: 'page-header' },
    el('div', {},
      el('h1', { class: 'page-title' }, `堆塑工序 · ${work.name}`),
      el('p', { class: 'page-desc' }, `按 ${LIFT_M}m 分层夯实自动生成工序与模板拆除顺序；沙料：含水 ${work.material.moisture}% / 粒径 ${work.material.particleSize}mm / 加胶 ${work.material.glueRatio}%。`),
    ),
    el('div', { class: 'header-actions' },
      el('a', { class: 'btn btn-primary', href: `#/briefing/${encodeURIComponent(workId)}` }, icon('doc', 16), '生成施工交底'),
    ),
  );
  page.appendChild(header);

  // 统计卡
  const cards = el('div', { class: 'stat-grid' },
    statCard('夯分层数', `${plan.layers.length} 层`, `层厚 ${LIFT_M}m`),
    statCard('总沙量', `${plan.layers.reduce((s, l) => s + l.sandT, 0).toFixed(1)} t`, `方量 ${plan.layers.reduce((s, l) => s + l.volumeM3, 0).toFixed(1)} m³`, 'blue'),
    statCard('模板段', `${plan.panels.length} 段`, `标准段长 ${plan.panelLenM}m`),
    statCard('拆除工位', `${plan.removal.length} 个`, '自上而下 · 对称拆除', 'orange'),
    statCard('预计工期', `${plan.totalHours} 工时`, '含制作/堆筑/雕刻/加固/拆模'),
  );
  page.appendChild(cards);

  const layout = el('div', { class: 'process-layout' });
  page.appendChild(layout);

  // ---------- 左：文档区 ----------
  const left = el('div', { class: 'process-docs' });

  // 工序时间线
  const timeline = el('div', { class: 'card' },
    el('div', { class: 'card-head' }, el('h2', {}, '施工工序流程'), badge(`${plan.steps.length} 步`, 'blue')),
    el('ol', { class: 'timeline' },
      ...plan.steps.map((s, i) => el('li', { class: 'timeline-item' },
        el('div', { class: `timeline-dot timeline-dot-${i < 3 ? 'blue' : i < 6 ? 'orange' : 'green'}` }, String(i + 1)),
        el('div', { class: 'timeline-body' },
          el('div', { class: 'timeline-title-row' },
            el('h3', {}, s.title),
            badge(s.phase, i < 3 ? 'blue' : i < 6 ? 'orange' : 'green'),
            el('span', { class: 'timeline-min' }, `约 ${s.minutes} 分钟`),
          ),
          el('p', { class: 'timeline-detail' }, s.detail),
          el('div', { class: 'timeline-meta' },
            el('span', {}, icon('cube', 13), ` 资源：${s.resource}`),
            el('span', {}, icon('check', 13), ` 验收：${s.check}`),
          ),
        ),
      )),
    ),
  );
  left.appendChild(timeline);

  // 分层表
  const layerTableWrap = el('div', { class: 'card' },
    el('div', { class: 'card-head' }, el('h2', {}, '分层夯实计划'), badge('点击行可在右侧定位层', 'gray')),
    el('div', { class: 'table-scroll table-max' },
      el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {},
          el('th', {}, '层'), el('th', {}, '标高 m'), el('th', {}, '层厚 m'),
          el('th', {}, '方量 m³'), el('th', {}, '用沙 t'), el('th', {}, '周长 m'),
          el('th', {}, '模板段'), el('th', {}, '夯实遍'), el('th', {}, '含水区间%'),
        )),
        el('tbody', { id: 'layer-tbody' },
          ...plan.layers.map((l) => el('tr', {
            class: 'layer-row', 'data-layer': String(l.layer),
            onClick: () => { stopPlay(); showLayer(l.layer, 'build'); },
          },
            el('td', { class: 'cell-strong' }, `L${l.layer + 1}`),
            el('td', {}, `${l.yBottomM}–${l.yTopM}`),
            el('td', {}, (l.yTopM - l.yBottomM).toFixed(2)),
            el('td', {}, l.volumeM3.toFixed(2)),
            el('td', {}, l.sandT.toFixed(2)),
            el('td', {}, l.perimeterM.toFixed(1)),
            el('td', {}, String(l.panelCount)),
            el('td', {}, `${l.passes} 遍`),
            el('td', {}, `${l.moistureLow}~${l.moistureHigh}`),
          )),
        ),
      ),
    ),
  );
  left.appendChild(layerTableWrap);

  // 拆模顺序表
  const layerFilter = el('select', { class: 'input input-sm', id: 'removal-filter' },
    el('option', { value: 'all' }, '全部层'),
    ...plan.layers.map((l) => el('option', { value: String(l.layer) }, `第 ${l.layer + 1} 层（L${l.layer + 1}）`)),
  ) as HTMLSelectElement;
  const removalTbody = el('tbody', { id: 'removal-tbody' });
  const removalCard = el('div', { class: 'card' },
    el('div', { class: 'card-head' },
      el('h2', {}, '模板拆除顺序'),
      el('div', { class: 'head-tools' }, layerFilter, badge(`${plan.removal.length} 工位`, 'orange')),
    ),
    el('div', { class: 'table-scroll table-max' },
      el('table', { class: 'data-table data-table-dense' },
        el('thead', {}, el('tr', {},
          el('th', { style: { width: '56px' } }, '顺序'),
          el('th', {}, '模板编号'), el('th', {}, '层'), el('th', {}, '方位'),
          el('th', {}, '拆除规则'), el('th', {}, '前置条件'),
        )),
        removalTbody,
      ),
    ),
  );
  left.appendChild(removalCard);

  function renderRemovalRows(filter: string): void {
    removalTbody.innerHTML = '';
    const rows = filter === 'all' ? plan.removal : plan.removal.filter((r) => String(r.layer) === filter);
    const frag = document.createDocumentFragment();
    for (const r of rows) {
      frag.appendChild(el('tr', {
        class: 'removal-row', 'data-seq': String(r.seq), 'data-layer': String(r.layer),
      },
        el('td', { class: 'cell-seq' }, String(r.seq)),
        el('td', { class: 'cell-mono' }, r.panelId),
        el('td', {}, `L${r.layer + 1}`),
        el('td', {}, sideLabel(r.side)),
        el('td', { class: 'cell-wrap' }, r.rule),
        el('td', { class: 'cell-wrap cell-muted' }, r.prereq),
      ));
    }
    removalTbody.appendChild(frag);
  }
  renderRemovalRows('all');
  layerFilter.addEventListener('change', () => renderRemovalRows(layerFilter.value));

  // 施工要点
  left.appendChild(el('div', { class: 'card' },
    el('div', { class: 'card-head' }, el('h2', {}, '工艺与安全要点')),
    el('ul', { class: 'note-list' }, ...plan.notes.map((n) => el('li', {}, icon('warn', 15), el('span', {}, n)))),
  ));

  layout.appendChild(left);

  // ---------- 右：3D 演示 ----------
  const viewport = el('div', { class: 'process-viewport' });
  const layerLabel = el('div', { class: 'band-label' }, '点击左侧分层或使用下方播放');
  viewport.appendChild(layerLabel);
  const viewer = new VoxelViewer(viewport);
  await viewer.setModelAsync(work.grid, work.vox, work.glue, { colorSalt: 4652200 + workId.length }, () => {});
  viewer.frameModel();

  const layerSlider = el('input', {
    type: 'range', min: 0, max: Math.max(0, plan.layers.length - 1), step: 1, value: 0, class: 'slider',
  }) as HTMLInputElement;

  const playBuildBtn = el('button', { class: 'btn btn-primary btn-sm', onClick: () => togglePlay('build') }, icon('play', 15), '播放堆筑');
  const playStripBtn = el('button', { class: 'btn btn-orange btn-sm', onClick: () => togglePlay('strip') }, icon('play', 15), '播放拆模');
  const stopBtn = el('button', { class: 'btn btn-ghost btn-sm', onClick: () => stopPlay() }, icon('pause', 15), '暂停');

  const right = el('div', { class: 'process-right' },
    el('div', { class: 'card viewer-card' },
      viewport,
      el('div', { class: 'band-controls' },
        el('div', { class: 'band-slider-row' },
          el('span', { class: 'slider-label' }, '层级'),
          layerSlider,
          el('span', { class: 'slider-value', id: 'layer-value' }, `L1/${plan.layers.length}`),
        ),
        el('div', { class: 'btn-row wrap' }, playBuildBtn, playStripBtn, stopBtn),
        el('div', { class: 'band-legend' },
          el('span', { class: 'legend-dot', style: { background: '#18a8d8' } }), '堆筑层带（自下而上）',
          el('span', { class: 'legend-dot', style: { background: '#ff6a1a' } }), '拆模层带（自上而下）',
        ),
      ),
    ),
  );
  layout.appendChild(right);

  function showLayer(idx: number, mode: 'build' | 'strip'): void {
    const l = plan.layers[Math.max(0, Math.min(plan.layers.length - 1, idx))];
    layerSlider.value = String(l.layer);
    const lv = document.getElementById('layer-value');
    if (lv) lv.textContent = `L${l.layer + 1}/${plan.layers.length}`;
    const color = mode === 'strip' ? 0xff6a1a : 0x18a8d8;
    viewer.setLayerBand(l.yBottomM, l.yTopM, color);
    layerLabel.textContent = mode === 'strip'
      ? `拆模演示：自上而下第 ${plan.layers.length - l.layer} 批 · 第 ${l.layer + 1} 层（标高 ${l.yBottomM}–${l.yTopM}m），同层对称拆除`
      : `堆筑：第 ${l.layer + 1} 层 / 共 ${plan.layers.length} 层（标高 ${l.yBottomM}–${l.yTopM}m，${l.passes} 遍夯实）`;
    layerLabel.style.borderColor = mode === 'strip' ? '#ff6a1a' : '#18a8d8';
    // 高亮表格行
    const tbodyId = mode === 'strip' ? 'removal-tbody' : 'layer-tbody';
    const tbody = document.getElementById(tbodyId);
    tbody?.querySelectorAll('tr').forEach((tr) => tr.classList.remove('row-highlight'));
    if (mode === 'build') {
      const row = document.querySelector(`#layer-tbody tr[data-layer="${l.layer}"]`);
      row?.classList.add('row-highlight');
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else {
      const first = document.querySelector(`#removal-tbody tr[data-layer="${l.layer}"]`) as HTMLElement | null;
      first?.classList.add('row-highlight');
      first?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  layerSlider.addEventListener('input', () => { stopPlay(); showLayer(Number(layerSlider.value), 'build'); });

  function stopPlay(): void {
    if (timer !== null) { window.clearInterval(timer); timer = null; }
    playing = null;
    playBuildBtn.innerHTML = ''; playBuildBtn.appendChild(icon('play', 15)); playBuildBtn.appendChild(document.createTextNode('播放堆筑'));
    playStripBtn.innerHTML = ''; playStripBtn.appendChild(icon('play', 15)); playStripBtn.appendChild(document.createTextNode('播放拆模'));
  }

  function togglePlay(mode: 'build' | 'strip'): void {
    if (playing === mode) { stopPlay(); return; }
    stopPlay();
    playing = mode;
    layerCursor = mode === 'build' ? 0 : plan.layers.length - 1;
    const btn = mode === 'build' ? playBuildBtn : playStripBtn;
    btn.innerHTML = ''; btn.appendChild(icon('pause', 15)); btn.appendChild(document.createTextNode('暂停'));
    showLayer(layerCursor, mode);
    timer = window.setInterval(() => {
      if (mode === 'build') {
        layerCursor++;
        if (layerCursor >= plan.layers.length) { stopPlay(); return; }
      } else {
        layerCursor--;
        if (layerCursor < 0) { stopPlay(); return; }
      }
      showLayer(layerCursor, mode);
    }, 850);
  }

  // 初始展示第一层
  showLayer(0, 'build');

  return () => {
    if (timer !== null) window.clearInterval(timer);
    viewer.dispose();
  };
}

function sideLabel(s: string): string {
  return { N: '北侧', S: '南侧', E: '东侧', W: '西侧' }[s] ?? s;
}
