/**
 * 应用入口：装配顶部导航与路由，首次启动播种三套内置测试作品。
 */
import './styles.css';
import { h, toast } from './ui/dom';
import { startRouter, navigate, type Route } from './app/router';
import { app } from './app/context';
import { compute } from './app/computeClient';
import { mountLibrary } from './pages/LibraryPage';
import { mountEditor } from './pages/EditorPage';
import { mountProcess } from './pages/ProcessPage';
import { mountSim } from './pages/SimPage';
import { mountStability } from './pages/StabilityPage';
import { mountBriefing } from './pages/BriefingPage';

const appRoot = document.getElementById('app');
if (!appRoot) throw new Error('#app root missing');

// ---- 外壳 ----
const navTabsHost = h('nav', { class: 'nav-tabs' });
const header = h('header', { class: 'app-header' },
  h('button', { class: 'brand', on: { click: () => navigate({ name: 'library' }) } },
    h('span', { class: 'brand-mark', text: '🏖️' }),
    h('span', { class: 'brand-text' }, h('strong', { text: '沙铸' }), h('small', { text: 'SAND CAST STUDIO' })),
  ),
  navTabsHost,
  h('div', { class: 'header-right' },
    h('span', { class: 'header-badge', text: '128³ · 209.7万体素' }),
    h('span', { class: 'header-badge worker-badge', text: 'Web Worker' }),
  ),
);
const main = h('main', { id: 'page', class: 'app-main' });
appRoot.appendChild(header);
appRoot.appendChild(main);

const WORK_TABS: Array<{ key: Route['name']; label: string; icon: string }> = [
  { key: 'edit', label: '造型编辑', icon: '✎' },
  { key: 'process', label: '堆塑工序', icon: '▤' },
  { key: 'sim', label: '风蚀推演', icon: '🌬' },
  { key: 'stability', label: '稳定性', icon: '⚠' },
  { key: 'briefing', label: '施工交底', icon: '📋' },
];

function renderHeader(r: Route): void {
  navTabsHost.innerHTML = '';
  if (r.name === 'library' || r.name === 'unknown') {
    navTabsHost.appendChild(h('span', { class: 'nav-home active', text: '作品库' }));
    return;
  }
  const id = r.id;
  for (const tab of WORK_TABS) {
    const active = r.name === tab.key;
    navTabsHost.appendChild(h('button', {
      class: `nav-tab ${active ? 'active' : ''}`,
      on: { click: () => navigate({ name: tab.key as 'edit', id }) },
    }, h('span', { class: 'nav-icon', text: tab.icon }), h('span', { text: tab.label })));
  }
}

let pageCleanup: (() => void) | null = null;

function routeHandler(r: Route): void {
  if (pageCleanup) {
    try { pageCleanup(); } catch (e) { console.error('页面清理失败', e); }
    pageCleanup = null;
  }
  renderHeader(r);
  // 重置主容器类名，避免上一页的 page-* 布局类残留叠加
  main.className = 'app-main';
  main.scrollTop = 0;
  main.innerHTML = '';
  try {
    switch (r.name) {
      case 'library':
        pageCleanup = mountLibrary(main);
        break;
      case 'edit':
        pageCleanup = mountEditor(main, r.id);
        break;
      case 'process':
        pageCleanup = mountProcess(main, r.id);
        break;
      case 'sim':
        pageCleanup = mountSim(main, r.id);
        break;
      case 'stability':
        pageCleanup = mountStability(main, r.id);
        break;
      case 'briefing':
        pageCleanup = mountBriefing(main, r.id);
        break;
      default:
        main.appendChild(h('div', { class: 'empty-state' },
          h('h3', { text: '页面不存在' }),
          h('p', { text: `未知路由：${r.path}` }),
          h('button', { class: 'btn btn-primary', text: '返回作品库', on: { click: () => navigate({ name: 'library' }) } })));
    }
  } catch (e) {
    console.error(e);
    toast(`页面挂载失败：${e instanceof Error ? e.message : String(e)}`, 'error', 8000);
  }
}

// 全局未捕获错误提示（不打断流程）
window.addEventListener('unhandledrejection', (e) => {
  console.error('unhandled rejection', e.reason);
  toast(`异步任务异常：${e.reason instanceof Error ? e.reason.message : String(e.reason)}`, 'error', 6000);
});

// ---- 启动引导：播种内置作品 ----
const bootMsg = h('div', { id: 'boot-msg', text: '正在初始化沙铸工作室…' });
const boot = h('div', { class: 'boot-overlay' },
  h('div', { class: 'boot-card' },
    h('div', { class: 'boot-logo', text: '🏖️' }),
    h('h1', { text: '沙铸 · 沙雕设计与风蚀推演系统' }),
    h('div', { class: 'spinner large' }),
    bootMsg,
  ),
);
document.body.appendChild(boot);

app.seedBuiltins((msg) => { bootMsg.textContent = msg; })
  .catch((e) => {
    console.error('播种失败', e);
    bootMsg.textContent = `内置作品播种失败（${e instanceof Error ? e.message : String(e)}），仍可新建作品使用`;
    window.setTimeout(() => boot.remove(), 1600);
  })
  .finally(() => {
    if (boot.isConnected) {
      boot.classList.add('hide');
      window.setTimeout(() => boot.remove(), 350);
    }
    startRouter(routeHandler);
  });

// 调试 / 自动化钩子（只读检查用）
(window as unknown as { __sandStudio?: unknown }).__sandStudio = { app, compute };
