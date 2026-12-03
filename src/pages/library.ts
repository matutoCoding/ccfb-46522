// 页面一：作品库 —— 卡片墙、新建空白作品、OBJ 导入、示例重置、删除/复制、各模块入口。
import { el, icon, toast, modal, confirmDialog, badge } from '../ui/components';
import { idb, resetBuiltinWorks } from '../data/db';
import { navigate, notifyWorksChanged } from '../app/router';
import { renderThumbnail } from '../three/thumbnail';
import { blankWork, workFromObjText } from '../core/works';
import { countOccupied } from '../core/voxel';
import { formatDate } from '../core/util';
import type { WorkRecord } from '../core/types';

export function mountLibrary(root: HTMLElement): () => void {
  const page = el('div', { class: 'page page-library' });
  root.appendChild(page);

  const header = el('div', { class: 'page-header' },
    el('div', {},
      el('h1', { class: 'page-title' }, '作品库'),
      el('p', { class: 'page-desc' }, '沙雕作品的本地资料库：体素模型、沙料参数、喷胶场与推演结果全部保存在 IndexedDB。内置三座 ≥200 万体素规模的测试作品与 60 天天气序列。'),
    ),
    el('div', { class: 'header-actions' },
      el('button', {
        class: 'btn btn-ghost', onClick: () => { void onReset(); },
      }, icon('refresh', 16), '重置示例作品'),
      el('button', {
        class: 'btn btn-ghost', onClick: () => fileInput.click(),
      }, icon('upload', 16), '导入 OBJ'),
      el('button', {
        class: 'btn btn-primary', onClick: () => onCreate(),
      }, icon('plus', 16), '新建作品'),
    ),
  );

  const fileInput = el('input', {
    type: 'file', accept: '.obj,text/plain', style: { display: 'none' },
    onChange: () => {
      const f = fileInput.files?.[0];
      if (f) void importObjFile(f);
      fileInput.value = '';
    },
  }) as HTMLInputElement;

  const statsBar = el('div', { class: 'library-stats' });
  const grid = el('div', { class: 'work-grid' });

  page.appendChild(header);
  page.appendChild(fileInput);
  page.appendChild(statsBar);
  page.appendChild(grid);

  async function importObjFile(f: File): Promise<void> {
    try {
      const text = await f.text();
      if (!/^\s*v\s+/m.test(text)) { toast('未在文件中找到 OBJ 顶点数据（v 行）', 'err'); return; }
      const id = `work-obj-${Date.now().toString(36)}`;
      const name = f.name.replace(/\.obj$/i, '') || 'OBJ 导入作品';
      const w = workFromObjText(id, name, text);
      const n = countOccupied(w.vox);
      if (n < 100) { toast('OBJ 体素化结果为空，请检查模型是否有效', 'err'); return; }
      await idb.putWork(w);
      notifyWorksChanged();
      toast(`OBJ 已体素化：${n.toLocaleString()} 个实沙体素`, 'ok');
      navigate(`#/edit/${encodeURIComponent(id)}`);
    } catch (e) {
      toast(`OBJ 导入失败：${e instanceof Error ? e.message : String(e)}`, 'err');
    }
  }

  function onCreate(): void {
    const nameInput = el('input', { class: 'input', placeholder: '例如：海边灯塔', value: `我的沙雕 ${new Date().toLocaleDateString()}` }) as HTMLInputElement;
    const presetSel = el('select', { class: 'input' },
      el('option', { value: 'standard' }, '标准网格 160×120×160（307 万格，0.05m/体素）'),
      el('option', { value: 'large' }, '大型网格 200×160×200（640 万格，0.05m/体素）'),
    ) as HTMLSelectElement;
    const m = modal({
      title: '新建体素作品',
      width: 520,
      body: el('div', { class: 'form-stack' },
        el('label', { class: 'form-field' }, el('span', {}, '作品名称'), nameInput),
        el('label', { class: 'form-field' }, el('span', {}, '网格规模'), presetSel),
        el('p', { class: 'form-hint' }, '新建作品带一层薄沙底；进入编辑器后可用笔刷堆塑/雕刻，或再次导入 OBJ 替换。'),
      ),
      actions: [
        { label: '取消', kind: 'ghost', onClick: (h) => h.close() },
        {
          label: '创建并进入编辑', kind: 'primary', onClick: async (h) => {
            const name = nameInput.value.trim() || '未命名作品';
            const id = `work-${Date.now().toString(36)}`;
            const w = blankWork(id, name, presetSel.value as 'standard' | 'large');
            await idb.putWork(w);
            notifyWorksChanged();
            h.close();
            toast('作品已创建', 'ok');
            navigate(`#/edit/${encodeURIComponent(id)}`);
          },
        },
      ],
    });
    setTimeout(() => nameInput.focus(), 50);
    void m;
  }

  async function onReset(): Promise<void> {
    const ok = await confirmDialog('将重新生成三座内置示例作品（覆盖同名示例的修改），用户自建作品不受影响。继续？', '重置示例作品');
    if (!ok) return;
    await resetBuiltinWorks();
    notifyWorksChanged();
    toast('示例作品与天气序列已重置', 'ok');
    await renderList();
  }

  async function onDelete(w: WorkRecord): Promise<void> {
    const ok = await confirmDialog(`确定删除作品「${w.name}」？其推演记录与分析结果将一并删除，不可恢复。`, '删除作品', true);
    if (!ok) return;
    await idb.deleteWork(w.id);
    notifyWorksChanged();
    toast(`已删除「${w.name}」`, 'info');
    await renderList();
  }

  async function onDuplicate(w: WorkRecord): Promise<void> {
    const id = `work-copy-${Date.now().toString(36)}`;
    const copy: WorkRecord = {
      ...w,
      id,
      name: `${w.name}（副本）`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      vox: w.vox.slice(),
      glue: w.glue.slice(),
      builtin: false,
    };
    await idb.putWork(copy);
    notifyWorksChanged();
    toast('已复制作品', 'ok');
    await renderList();
  }

  async function renderList(): Promise<void> {
    const works = await idb.listWorks();
    statsBar.innerHTML = '';
    grid.innerHTML = '';
    const totalCells = works.reduce((s, w) => s + w.grid.nx * w.grid.ny * w.grid.nz, 0);
    const totalVox = works.reduce((s, w) => s + countOccupied(w.vox), 0);
    statsBar.appendChild(el('div', { class: 'library-stat' }, el('strong', {}, String(works.length)), el('span', {}, '件作品')));
    statsBar.appendChild(el('div', { class: 'library-stat' }, el('strong', {}, totalCells.toLocaleString()), el('span', {}, '网格单元格')));
    statsBar.appendChild(el('div', { class: 'library-stat' }, el('strong', {}, totalVox.toLocaleString()), el('span', {}, '实沙体素')));
    statsBar.appendChild(el('div', { class: 'library-stat library-stat-note' },
      badge('可复现', 'green'), el('span', {}, '推演固定种子，同输入逐字节一致')));

    for (const w of works) {
      const occupied = countOccupied(w.vox);
      const card = el('article', { class: 'work-card' });
      const thumbWrap = el('div', { class: 'work-thumb' },
        el('canvas', { class: 'thumb-canvas', width: 360, height: 240 }) as HTMLCanvasElement,
        w.builtin ? el('span', { class: 'thumb-tag' }, '内置测试') : null,
      );
      const canvas = thumbWrap.querySelector('canvas')!;
      // 缩略图绘制放到下一帧，避免阻塞列表首屏
      requestAnimationFrame(() => { try { renderThumbnail(canvas as HTMLCanvasElement, w); } catch { /* ignore */ } });

      const body = el('div', { class: 'work-card-body' },
        el('div', { class: 'work-card-title-row' },
          el('h3', { class: 'work-card-title', title: w.name }, w.name),
          w.builtin ? badge('示例', 'blue') : badge('我的', 'gray'),
        ),
        el('p', { class: 'work-card-desc' }, w.description),
        el('div', { class: 'work-meta' },
          el('span', {}, `网格 ${w.grid.nx}×${w.grid.ny}×${w.grid.nz}`),
          el('span', {}, `实沙 ${(occupied / 10000).toFixed(1)} 万`),
          el('span', {}, `含水 ${w.material.moisture}%`),
          el('span', {}, `胶 ${w.material.glueRatio}%`),
        ),
        el('div', { class: 'work-meta work-meta-time' }, `更新于 ${formatDate(w.updatedAt)}`),
      );

      const actions = el('div', { class: 'work-card-actions' },
        el('button', { class: 'btn btn-primary btn-sm', onClick: () => navigate(`#/edit/${encodeURIComponent(w.id)}`) },
          icon('edit', 15), '造型编辑'),
        el('div', { class: 'card-icon-group' },
          iconBtnLink('process', '堆塑工序', `#/process/${encodeURIComponent(w.id)}`),
          iconBtnLink('wind', '风蚀推演', `#/erosion/${encodeURIComponent(w.id)}`),
          iconBtnLink('shield', '稳定性', `#/stability/${encodeURIComponent(w.id)}`),
          iconBtnLink('doc', '施工交底', `#/briefing/${encodeURIComponent(w.id)}`),
          iconBtn('copy', '复制作品', () => void onDuplicate(w)),
          iconBtn('trash', '删除作品', () => void onDelete(w), 'danger'),
        ),
      );

      card.appendChild(thumbWrap);
      card.appendChild(body);
      card.appendChild(actions);
      grid.appendChild(card);
    }
  }

  function iconBtnLink(name: string, label: string, href: string): HTMLElement {
    return el('a', { class: 'icon-btn', href, title: label, 'aria-label': label }, icon(name, 16));
  }
  function iconBtn(name: string, label: string, onClick: () => void, tone = 'ghost'): HTMLElement {
    return el('button', { class: `icon-btn icon-btn-${tone}`, title: label, 'aria-label': label, onClick }, icon(name, 16));
  }

  void renderList();
  return () => { /* 页面节点由路由切换统一移除 */ };
}
