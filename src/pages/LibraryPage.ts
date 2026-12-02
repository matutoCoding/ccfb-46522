/**
 * 作品库页面：内置测试作品 / 用户作品卡片、新建空白、OBJ 导入（Worker 体素化）、
 * 复制、删除，以及系统能力与性能指标说明。
 */
import { h, toast, modal, confirmDialog, formatDate, formatNumber, badge, readFileAsText } from '../ui/dom';
import { db, type WorkRecord } from '../core/db';
import { app } from '../app/context';
import { navigate } from '../app/router';
import { compute } from '../app/computeClient';
import { INNER_CELLS } from '../core/grid';
import { WEATHER_PRESETS } from '../core/weather';

export function mountLibrary(root: HTMLElement): () => void {
  const cleanupFns: Array<() => void> = [];
  root.classList.add('page-library');

  const hero = h('section', { class: 'lib-hero' },
    h('div', { class: 'lib-hero-text' },
      h('h1', { text: '沙铸 · 海边沙雕设计与风蚀推演系统' }),
      h('p', { text: '体素雕刻 / OBJ 导入 · 分层夯实工序 · 可复现 60 天风蚀推演 · 悬挑薄壁自动标红 · 施工交底与风险清单导出' }),
      h('div', { class: 'hero-stats' },
        heroStat(`${formatNumber(INNER_CELLS)}`, '体素网格规模'),
        heroStat('60 天 / 9+1 周', '风蚀推演周期'),
        heroStat('Web Worker', '重算不卡编辑'),
        heroStat('IndexedDB', '作品本地持久化'),
        heroStat('种子哈希', '结果可复现校验'),
      ),
    ),
    h('div', { class: 'lib-hero-actions' },
      h('button', {
        class: 'btn btn-primary btn-lg', text: '＋ 新建空白作品',
        on: { click: () => newWorkDialog() },
      }),
      h('button', {
        class: 'btn btn-secondary btn-lg', text: '导入 OBJ',
        on: { click: () => fileInput.click() },
      }),
      h('button', {
        class: 'btn btn-ghost btn-lg', text: '示例：海拱门 OBJ',
        on: { click: () => void loadSampleObj() },
      }),
    ),
  );

  const fileInput = h('input', {
    attrs: { type: 'file', accept: '.obj,text/plain', multiple: 'false' },
    style: { display: 'none' },
    on: {
      change: () => {
        const f = (fileInput as HTMLInputElement).files?.[0];
        if (f) void importObjFile(f);
        fileInput.value = '';
      },
    },
  }) as HTMLInputElement;

  const gridWrap = h('div', { class: 'works-grid-wrap' });
  const statusLine = h('div', { class: 'lib-status', text: '正在读取作品库…' });

  root.append(hero, fileInput, statusLine, gridWrap);

  // 拖放导入
  const dragOver = (e: DragEvent): void => { e.preventDefault(); root.classList.add('drag-over'); };
  const dragLeave = (e: DragEvent): void => { if (e.target === root) root.classList.remove('drag-over'); };
  const drop = (e: DragEvent): void => {
    e.preventDefault();
    root.classList.remove('drag-over');
    const f = e.dataTransfer?.files?.[0];
    if (f && /\.obj$/i.test(f.name)) void importObjFile(f);
    else if (f) toast('仅支持 .obj 文件', 'warn');
  };
  root.addEventListener('dragover', dragOver);
  root.addEventListener('dragleave', dragLeave);
  root.addEventListener('drop', drop);
  cleanupFns.push(() => {
    root.removeEventListener('dragover', dragOver);
    root.removeEventListener('dragleave', dragLeave);
    root.removeEventListener('drop', drop);
  });

  const dragMask = h('div', { class: 'drag-mask' }, h('div', { text: '松开以导入 OBJ 并体素化' }));
  root.appendChild(dragMask);

  async function refresh(): Promise<void> {
    const works = await db.getAllWorks();
    statusLine.textContent = `共 ${works.length} 件作品 · 内置 3 套测试作品与天气序列已就绪`;
    gridWrap.innerHTML = '';
    if (works.length === 0) {
      gridWrap.appendChild(h('div', { class: 'empty-state' },
        h('h3', { text: '作品库为空' }),
        h('p', { text: '新建空白作品，或导入 OBJ 开始设计；首次启动会自动播种三套测试作品。' }),
      ));
      return;
    }
    for (const w of works) gridWrap.appendChild(renderCard(w));
  }

  function renderCard(w: WorkRecord): HTMLElement {
    const solid = countSolid(w.field.occ);
    const preset = WEATHER_PRESETS.find((p) => p.id === w.weatherPresetId);
    const thumb = h('div', { class: 'work-thumb' },
      w.thumbnail
        ? h('img', { attrs: { src: w.thumbnail, alt: w.name }, loading: 'lazy' })
        : h('div', { class: 'work-thumb-fallback', html: '🏖️' }),
      h('div', { class: 'work-kind-badge' }, badge(w.builtin ? '内置测试' : w.kind === 'obj' ? 'OBJ 导入' : w.kind === 'blank' ? '空白' : '我的作品', w.builtin ? 'sand' : 'blue')),
    );
    const card = h('article', { class: 'work-card' },
      thumb,
      h('div', { class: 'work-card-body' },
        h('h3', { class: 'work-name', text: w.name }),
        h('p', { class: 'work-desc', text: w.description }),
        h('div', { class: 'work-meta' },
          metaItem('体素', formatNumber(solid)),
          metaItem('含水率', `${w.material.moisturePct}%`),
          metaItem('粒径', `${w.material.grainMm}mm`),
          metaItem('加胶', `${w.material.gluePct}%`),
        ),
        h('div', { class: 'work-meta' },
          metaItem('天气', preset?.name ?? w.weatherPresetId),
          metaItem('更新', formatDate(w.updatedAt).slice(5, 16)),
        ),
        h('div', { class: 'work-card-actions' },
          h('button', { class: 'btn btn-primary', text: '造型编辑', on: { click: () => navigate({ name: 'edit', id: w.id }) } }),
          h('button', { class: 'btn btn-ghost', title: '风蚀推演', text: '风蚀', on: { click: () => navigate({ name: 'sim', id: w.id }) } }),
          h('button', { class: 'btn btn-ghost', title: '稳定性', text: '稳定', on: { click: () => navigate({ name: 'stability', id: w.id }) } }),
          h('button', { class: 'btn btn-ghost', title: '施工交底', text: '交底', on: { click: () => navigate({ name: 'briefing', id: w.id }) } }),
        ),
        h('div', { class: 'work-card-tools' },
          h('button', { class: 'link-btn', text: '复制', on: { click: async (e) => { e.stopPropagation(); await duplicate(w.id); } } }),
          h('button', { class: 'link-btn danger', text: '删除', on: { click: async (e) => { e.stopPropagation(); await remove(w); } } }),
        ),
      ),
    );
    card.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      navigate({ name: 'edit', id: w.id });
    });
    return card;
  }

  function newWorkDialog(): void {
    const input = h('input', { class: 'text-input', attrs: { placeholder: '例如：沙雕节主作品 · 鲸跃', maxlength: '40' } }) as HTMLInputElement;
    modal('新建空白作品', h('div', {}, h('label', { class: 'form-label', text: '作品名称' }), input), [
      { label: '取消' },
      {
        label: '创建并编辑', primary: true,
        onClick: (close) => {
          const name = input.value.trim() || `未命名作品 ${new Date().toLocaleDateString('zh-CN')}`;
          close();
          void app.createBlank(name).then((s) => {
            toast('作品已创建', 'success');
            navigate({ name: 'edit', id: s.id });
          });
        },
      },
    ]);
    window.setTimeout(() => input.focus(), 60);
  }

  async function importObjFile(file: File): Promise<void> {
    const text = await readFileAsText(file);
    const name = file.name.replace(/\.obj$/i, '').slice(0, 40) || 'OBJ 导入作品';
    await importObjContent(name, text);
  }

  async function loadSampleObj(): Promise<void> {
    try {
      const resp = await fetch('samples/sea-arch.obj');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();
      await importObjContent('示例 · 海拱门', text);
    } catch (e) {
      toast(`示例 OBJ 加载失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  }

  async function importObjContent(name: string, text: string): Promise<void> {
    const closeLoading = modal('正在导入 OBJ', h('div', { class: 'loading-box' },
      h('div', { class: 'spinner' }),
      h('p', { text: `体素化「${name}」…（209 万网格，Worker 中运行）` }),
    ));
    try {
      const { field, triangles, voxels } = await compute.voxelizeObj(text, name);
      const s = await app.createFromObj(name, field, triangles);
      closeLoading();
      toast(`OBJ 体素化完成：${triangles} 三角形 → ${formatNumber(voxels)} 实心体素`, 'success', 5200);
      navigate({ name: 'edit', id: s.id });
    } catch (err) {
      closeLoading();
      toast(`OBJ 导入失败：${err instanceof Error ? err.message : String(err)}`, 'error', 6000);
    }
  }

  async function duplicate(id: string): Promise<void> {
    try {
      const s = await app.duplicateWork(id);
      toast('已复制作品', 'success');
      await refresh();
      navigate({ name: 'edit', id: s.id });
    } catch (e) {
      toast(`复制失败：${String(e)}`, 'error');
    }
  }

  async function remove(w: WorkRecord): Promise<void> {
    const ok = await confirmDialog('删除作品', `确定删除「${w.name}」及其全部体素、推演记录吗？此操作不可撤销。`);
    if (!ok) return;
    await app.deleteWork(w.id);
    toast('作品已删除', 'info');
    await refresh();
  }

  void refresh();

  return () => {
    cleanupFns.forEach((fn) => fn());
  };
}

function heroStat(value: string, label: string): HTMLElement {
  return h('div', { class: 'hero-stat' }, h('strong', { text: value }), h('span', { text: label }));
}

function metaItem(label: string, value: string): HTMLElement {
  return h('div', { class: 'meta-item' }, h('span', { class: 'meta-k', text: label }), h('span', { class: 'meta-v', text: value }));
}

function countSolid(occ: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < occ.length; i++) if (occ[i] === 1) n++;
  return n;
}
