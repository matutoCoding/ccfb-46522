// 应用入口：播种内置数据 -> 挂载外壳 -> 路由分发页面（支持异步页面与清理）。
import './styles.css';
import { seedBuiltinsIfNeeded } from './data/db';
import { createShell } from './app/shell';
import { onRouteChange, parseHash, type Route } from './app/router';
import { mountLibrary } from './pages/library';
import { mountEditor } from './pages/editor';
import { mountProcess } from './pages/process';
import { mountErosion } from './pages/erosion';
import { mountStability } from './pages/stability';
import { mountBriefing } from './pages/briefing';

type Cleanup = (() => void | Promise<void>) | undefined;

async function bootstrap(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) throw new Error('#app root missing');

  // 首次启动生成内置作品与天气序列（可能耗时数百毫秒）
  try {
    const seeded = await seedBuiltinsIfNeeded();
    if (seeded.seeded) console.info(`[SandScape] 已播种 ${seeded.works} 座内置测试作品`);
  } catch (e) {
    console.error('[SandScape] 内置数据播种失败', e);
  }

  const shell = createShell(app);
  await shell.refreshWorks();

  let cleanup: Cleanup;
  let renderSeq = 0;

  async function render(r: Route): Promise<void> {
    const seq = ++renderSeq;
    if (cleanup) {
      const c = cleanup;
      cleanup = undefined;
      try { await c(); } catch (e) { console.error('page cleanup error', e); }
    }
    if (seq !== renderSeq) return; // 已被更新的路由取代
    shell.sync(r);
    const view = shell.view;
    view.innerHTML = '';
    view.scrollTop = 0;

    try {
      if (r.name === 'library') {
        cleanup = mountLibrary(view);
      } else if (r.id) {
        switch (r.name) {
          case 'edit': cleanup = await mountEditor(view, r.id); break;
          case 'process': cleanup = await mountProcess(view, r.id); break;
          case 'erosion': cleanup = await mountErosion(view, r.id); break;
          case 'stability': cleanup = await mountStability(view, r.id); break;
          case 'briefing': cleanup = await mountBriefing(view, r.id); break;
        }
      }
    } catch (e) {
      console.error('page mount failed', e);
      view.appendChild(Object.assign(document.createElement('div'), {
        className: 'page',
        innerHTML: `<div class="empty-state"><h2>页面加载失败</h2><p>${(e instanceof Error ? e.message : String(e)).replace(/</g, '&lt;')}</p><a class="btn btn-primary" href="#/">返回作品库</a></div>`,
      }));
    }
  }

  onRouteChange((r) => { void render(r); });
  void render(parseHash());
}

void bootstrap();
