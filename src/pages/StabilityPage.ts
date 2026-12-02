/**
 * 稳定性页面：开工前结构评估。
 * Worker 全量分析 -> 视口红/橙叠加 + 定位标记 + 评分仪表 + 风险清单；
 * 可切换查看「设计方案」与「最近推演终态」；支持导出风险清单。
 */
import { h, toast, badge, downloadText, downloadJSON, formatNumber } from '../ui/dom';
import { app, type WorkSession } from '../app/context';
import { navigate } from '../app/router';
import { compute } from '../app/computeClient';
import { VoxelViewer } from '../three/Viewer';
import { analyzeStability, type StabilityReport } from '../core/stability';
import { scoreGauge } from '../ui/charts';
import { voxelCenterWorld } from '../core/grid';
import type { FieldArrays } from '../core/types';

type SourceMode = 'design' | 'final';

export function mountStability(root: HTMLElement, workId: string): () => void {
  root.classList.add('page-stability');
  root.innerHTML = '<div class="page-loading"><div class="spinner"></div><p>正在进行稳定性分析…</p></div>';

  let disposed = false;
  let viewer: VoxelViewer | null = null;
  let session: WorkSession | null = null;
  let designReport: StabilityReport | null = null;
  let finalReport: StabilityReport | null = null;
  let mode: SourceMode = 'design';
  let analyzing = false;
  let showOverlay = true;

  const viewerHost = h('div', { class: 'viewer-host stability-viewer-host' });
  const viewerCard = h('section', { class: 'card stability-viewer-card' },
    h('div', { class: 'card-head' },
      h('h2', { text: '三维风险标红' }),
      h('div', { class: 'seg-group' },
        segBtn('design', '设计方案'),
        segBtn('final', '推演终态（风蚀后）'),
      ),
    ),
    viewerHost,
    h('div', { class: 'viewer-legend' },
      legendDot('#ff3b30', '悬挑 / 跨空超限'),
      legendDot('#ff9500', '薄壁（<0.24m）'),
      h('button', { class: 'btn btn-sm btn-ghost', text: '切换叠加层', on: { click: () => { showOverlay = !showOverlay; applyOverlay(); } } }),
    ),
  );

  const reportHost = h('div', { class: 'stability-report' });
  const rightCard = h('aside', { class: 'card stability-side' }, reportHost);

  const topBar = h('div', { class: 'page-action-bar' },
    h('button', { class: 'btn btn-secondary', text: '↻ 重新分析', on: { click: () => void analyze() } }),
    h('button', { class: 'btn btn-primary', text: '前往编辑器加固', on: { click: () => navigate({ name: 'edit', id: workId }) } }),
    h('button', { class: 'btn btn-ghost', text: '导出风险清单 MD', on: { click: () => exportRiskMd() } }),
    h('button', { class: 'btn btn-ghost', text: '导出风险清单 JSON', on: { click: () => exportRiskJson() } }),
    h('button', { class: 'btn btn-secondary', text: '施工交底 →', on: { click: () => navigate({ name: 'briefing', id: workId }) } }),
  );

  const layout = h('div', { class: 'stability-layout' }, topBar, h('div', { class: 'stability-grid' }, viewerCard, rightCard));
  root.innerHTML = '';
  root.appendChild(layout);

  function segBtn(id: SourceMode, label: string): HTMLButtonElement {
    return h('button', {
      class: `seg-btn ${id === mode ? 'active' : ''}`, text: label,
      on: { click: () => { mode = id; refreshMode(); } },
    }) as HTMLButtonElement;
  }
  function legendDot(color: string, text: string): HTMLElement {
    return h('span', { class: 'legend-item' }, h('i', { class: 'dot', style: `background:${color}` }), text);
  }

  void app.openWork(workId).then(async (s) => {
    if (disposed) return;
    session = s;
    viewer = new VoxelViewer(viewerHost);
    viewer.setOrbitEnabled(true);
    viewer.setSource(s.field, 'normal', s.material.sandColor);
    viewer.frameBounds(s.field.bounds());
    await analyze();
  }).catch((e) => {
    root.innerHTML = '';
    root.appendChild(h('div', { class: 'empty-state' }, h('h3', { text: '加载失败' }), h('p', { text: String(e) }), h('button', { class: 'btn btn-primary', text: '返回作品库', on: { click: () => navigate({ name: 'library' }) } })));
  });

  function currentReport(): StabilityReport | null {
    return mode === 'design' ? designReport : finalReport;
  }
  function currentSource(): FieldArrays | null {
    if (!session) return null;
    if (mode === 'design') return session.field;
    const r = app.latestRuns.get(workId);
    return r ? r.finalField : null;
  }

  async function analyze(): Promise<void> {
    if (!session || analyzing) return;
    analyzing = true;
    reportHost.innerHTML = '<div class="loading-box"><div class="spinner"></div><p>Worker 线扫描分析中…</p></div>';
    try {
      designReport = await compute.analyze(session.field, session.material);
      const sim = app.latestRuns.get(workId);
      if (sim) {
        finalReport = await compute.analyze(sim.finalField, session.material);
      } else {
        finalReport = null;
        const finalBtn = viewerCard.querySelector<HTMLButtonElement>('.seg-group .seg-btn:nth-child(2)');
        if (finalBtn) { finalBtn.disabled = true; finalBtn.title = '请先在风蚀推演页运行推演'; }
      }
      if (disposed) return;
      refreshMode();
      toast(`稳定性分析完成：评分 ${designReport.score}（${designReport.analysisMs}ms）`, 'success');
    } catch (e) {
      reportHost.innerHTML = '';
      reportHost.appendChild(h('div', { class: 'empty-inline', text: `分析失败：${String(e)}` }));
    } finally {
      analyzing = false;
    }
  }

  function refreshMode(): void {
    const src = currentSource();
    const rep = currentReport();
    if (viewer && src) {
      viewer.setSource(src, 'normal', session!.material.sandColor);
      const b = (src as { bounds?: () => ReturnType<WorkSession['field']['bounds']> }).bounds?.();
      if (b) viewer.frameBounds(b);
    }
    // 分段按钮态
    viewerCard.querySelectorAll<HTMLButtonElement>('.seg-group .seg-btn').forEach((b, i) => {
      b.classList.toggle('active', (i === 0 && mode === 'design') || (i === 1 && mode === 'final'));
    });
    applyOverlay();
    renderReport(rep);
  }

  function applyOverlay(): void {
    const rep = currentReport();
    if (!viewer) return;
    viewer.setRiskMask(showOverlay && rep ? rep.riskMask : null);
    if (rep) {
      viewer.setMarkers(rep.segments.map((s) => ({
        x: s.tip.x, y: s.tip.y, z: s.tip.z,
        level: s.risk ? (s.lengthM > s.allowM * 1.6 ? 'high' : 'medium') : 'low',
      })));
    }
  }

  function renderReport(rep: StabilityReport | null): void {
    reportHost.innerHTML = '';
    if (!rep) {
      reportHost.appendChild(h('div', { class: 'empty-state' },
        h('h3', { text: mode === 'final' ? '暂无推演终态' : '无报告' }),
        h('p', { text: mode === 'final' ? '请先到「风蚀推演」页运行 60 天推演，再查看风蚀后的结构状态。' : '' }),
        h('button', { class: 'btn btn-primary', text: '前往风蚀推演', on: { click: () => navigate({ name: 'sim', id: workId }) } })));
      return;
    }
    reportHost.appendChild(h('div', { class: 'report-gauge-row' }, scoreGauge(rep.score, mode === 'design' ? '设计方案评分' : '推演终态评分')));

    const stats = h('div', { class: 'stat-grid-2' },
      stat('最大悬挑', `${rep.maxCantileverM.toFixed(2)}m`, rep.riskySegmentCount ? `${rep.riskySegmentCount} 处超限段` : '在允许范围', rep.maxCantileverM > 0.6 ? 'red' : 'green'),
      stat('最大拱跨', `${rep.maxSpanM.toFixed(2)}m`, '需模板支撑', 'blue'),
      stat('薄壁体素', formatNumber(rep.thinVoxelCount), `最小 ${rep.minThicknessM.toFixed(2)}m`, rep.thinVoxelCount > 0 ? 'orange' : 'green'),
      stat('实心 / 表面', `${formatNumber(rep.solidCount)}`, `表面 ${formatNumber(rep.surfaceCount)}`, ''),
    );
    reportHost.appendChild(stats);

    reportHost.appendChild(h('h3', { class: 'result-subtitle', text: `主要悬挑 / 跨空段（Top ${rep.segments.length}）` }));
    const list = h('div', { class: 'seg-list' });
    for (const s of rep.segments) {
      const w = voxelCenterWorld(s.tip.x, s.tip.y, s.tip.z);
      list.appendChild(h('button', {
        class: `seg-row ${s.risk ? 'risk' : 'ok'}`,
        on: { click: () => viewer?.focusPoint(w.wx, w.wy, w.wz, 3.0) },
      },
        h('span', { class: 'seg-kind', text: s.kind === 'cantilever' ? '悬挑' : s.kind === 'span' ? '拱跨' : '段' }),
        h('span', { class: 'seg-len', text: `${s.lengthM.toFixed(2)}m / 允许 ${s.allowM.toFixed(2)}m（胶强 ${(s.avgGlueByte / 255 * 100).toFixed(0)}%）` }),
        s.risk ? badge('超限', 'red') : badge('满足', 'green'),
      ));
    }
    reportHost.appendChild(list);

    reportHost.appendChild(h('h3', { class: 'result-subtitle', text: `风险清单（${rep.risks.length}）` }));
    const riskList = h('div', { class: 'risk-cards' });
    for (const r of rep.risks) {
      riskList.appendChild(h('div', { class: `risk-card level-${r.level}` },
        h('div', { class: 'risk-card-head' }, badge(r.level === 'high' ? '高风险' : r.level === 'medium' ? '中风险' : '低风险', r.level === 'high' ? 'red' : r.level === 'medium' ? 'orange' : 'gray'), h('span', { class: 'risk-cat', text: r.category }), h('code', { class: 'risk-id', text: r.id })),
        h('h4', { text: r.title }),
        h('p', { class: 'risk-detail', text: r.detail }),
        h('p', { class: 'risk-suggest', html: `💡 ${r.suggestion}` }),
      ));
    }
    reportHost.appendChild(riskList);
  }

  function currentRisksForExport() {
    const rep = currentReport();
    return rep ? rep.risks : [];
  }

  function exportRiskMd(): void {
    const risks = currentRisksForExport();
    const rep = currentReport();
    const md = [
      `# 风险清单 · ${session?.name ?? workId}`,
      '',
      `来源：${mode === 'design' ? '设计方案稳定性分析' : '风蚀推演终态分析'}；评分 ${rep?.score ?? '-'}；生成时间 ${new Date().toLocaleString('zh-CN')}`,
      '',
      '| 编号 | 等级 | 类别 | 风险 | 处置建议 |',
      '| --- | --- | --- | --- | --- |',
      ...risks.map((r) => `| ${r.id} | ${r.level} | ${r.category} | ${r.title} ${r.detail} | ${r.suggestion} |`),
      '',
    ].join('\n');
    downloadText(`风险清单-${session?.name ?? workId}.md`, md, 'text/markdown');
    toast('风险清单 Markdown 已下载', 'success');
  }
  function exportRiskJson(): void {
    downloadJSON(`风险清单-${session?.name ?? workId}.json`, {
      workId, mode, score: currentReport()?.score,
      maxCantileverM: currentReport()?.maxCantileverM,
      risks: currentRisksForExport(),
    });
    toast('风险清单 JSON 已下载', 'success');
  }

  return () => {
    disposed = true;
    viewer?.dispose();
  };
}

function stat(label: string, value: string, sub: string, tone: '' | 'red' | 'orange' | 'green' | 'blue'): HTMLElement {
  return h('div', { class: `stat-card ${tone ? `tone-${tone}` : ''}` },
    h('div', { class: 'stat-label', text: label }),
    h('div', { class: 'stat-value', text: value }),
    sub ? h('div', { class: 'stat-sub', text: sub }) : null,
  );
}
