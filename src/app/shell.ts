// 应用外壳：左侧导航 + 作品切换 + 右侧页面容器。
import { el, icon } from '../ui/components';
import { idb } from '../data/db';
import { navigate, parseHash, type Route } from './router';

export interface Shell {
  view: HTMLElement;
  sync: (r: Route) => void;
  refreshWorks: () => Promise<void>;
}

const SECTIONS = [
  { name: 'edit', label: '造型编辑', icon: 'edit' },
  { name: 'process', label: '堆塑工序', icon: 'process' },
  { name: 'erosion', label: '风蚀推演', icon: 'wind' },
  { name: 'stability', label: '稳定性', icon: 'shield' },
  { name: 'briefing', label: '施工交底', icon: 'doc' },
] as const;

export function createShell(root: HTMLElement): Shell {
  root.innerHTML = ''; // 移除 index.html 中的启动 splash
  root.classList.add('app-root');

  const libraryLink = el('a', {
    class: 'nav-item', href: '#/', 'data-route': 'library',
  }, icon('library', 18), el('span', {}, '作品库'), el('span', { class: 'nav-tag' }, '库'));

  const workSelect = el('select', { class: 'work-select', 'aria-label': '切换作品' }) as HTMLSelectElement;
  workSelect.addEventListener('change', () => {
    const id = workSelect.value;
    if (!id) return;
    const cur = parseHash();
    const section = cur.name !== 'library' ? cur.name : 'edit';
    navigate(`#/${section}/${encodeURIComponent(id)}`);
  });

  const sectionLinks = SECTIONS.map((s) => {
    const a = el('a', {
      class: 'nav-item nav-section',
      href: '#/edit', // 同步时更新
      'data-section': s.name,
    }, icon(s.icon, 17), el('span', {}, s.label));
    return a;
  });

  const workContext = el('div', { class: 'work-context', hidden: true },
    el('div', { class: 'nav-section-label' }, '当前作品'),
    workSelect,
    el('nav', { class: 'nav-sections' }, ...sectionLinks),
  );

  const sidebar = el('aside', { class: 'sidebar' },
    el('div', { class: 'brand' },
      el('div', { class: 'brand-mark' }, icon('cube', 26)),
      el('div', { class: 'brand-text' },
        el('strong', {}, '沙雕工坊'),
        el('span', {}, 'SandScape · 风蚀推演'),
      ),
    ),
    el('nav', { class: 'nav-main' }, libraryLink),
    workContext,
    el('div', { class: 'sidebar-foot' },
      el('div', { class: 'status-chip' }, el('span', { class: 'dot dot-green' }), '体素规模 ≥ 200 万'),
      el('div', { class: 'status-chip' }, el('span', { class: 'dot dot-green' }), 'Web Worker 重算'),
      el('div', { class: 'status-chip' }, el('span', { class: 'dot dot-green' }), 'IndexedDB 本地库'),
    ),
  );

  const view = el('main', { class: 'main', id: 'view' });
  root.appendChild(sidebar);
  root.appendChild(view);

  async function refreshWorks(): Promise<void> {
    const works = await idb.listWorks();
    const cur = parseHash();
    const prev = workSelect.value || cur.id || '';
    workSelect.innerHTML = '';
    workSelect.appendChild(el('option', { value: '' }, '— 选择作品 —'));
    for (const w of works) {
      const opt = el('option', { value: w.id }, w.name + (w.builtin ? '（示例）' : '')) as HTMLOptionElement;
      workSelect.appendChild(opt);
    }
    workSelect.value = works.some((w) => w.id === prev) ? prev : (cur.id ?? '');
  }

  function sync(r: Route): void {
    libraryLink.classList.toggle('active', r.name === 'library');
    const inWork = r.name !== 'library' && !!r.id;
    workContext.hidden = !inWork;
    if (r.id) workSelect.value = r.id;
    for (const a of sectionLinks) {
      const name = a.dataset.section;
      a.classList.toggle('active', r.name === name);
      if (r.id) a.setAttribute('href', `#/${name}/${encodeURIComponent(r.id)}`);
    }
  }

  window.addEventListener('works-changed', () => { void refreshWorks(); });

  return { view, sync, refreshWorks };
}
