// 页面四：稳定性 —— 调用 Worker 做悬挑/薄壁距离场分析，3D 红/橙旗标叠加，
// 指标卡 + 风险清单 + 一键定位；可切换分析“当前造型”或“最近推演的某周帧”，导出风险清单 CSV。
import { el, icon, toast, badge, statCard } from '../ui/components';
import { idb } from '../data/db';
import { simClient } from '../data/workerClient';
import { VoxelViewer, voxelWorld } from '../three/VoxelViewer';
import { allowableOverhangM, minWallThicknessM } from '../core/sand';
import { averageGlueStrength } from '../core/stability';
import { downloadText, formatDate } from '../core/util';
import type { WorkRecord, StabilityResult, RunRecord, RiskItem, AnalysisRecord } from '../core/types';

export async function mountStability(root: HTMLElement, workId: string): Promise<() => void> {
  const loadedWork = await idb.getWork(workId);
  if (!loadedWork) {
    root.appendChild(el('div', { class: 'page' }, el('div', { class: 'empty-state' }, el('h2', {}, '作品不存在'), el('a', { class: 'btn btn-primary', href: '#/' }, '返回作品库'))));
    return () => {};
  }
  const work: WorkRecord = loadedWork;
  const runs = await idb.runsForWork(workId);
  const latestRun: RunRecord | null = runs[0] ?? null;

  // 初始限值与引擎/核心分析口径一致：材料参数 + 作品喷胶场平均强度
  const avgGlue = averageGlueStrength(work.glue, work.vox);
  let ohLimit = allowableOverhangM(work.material.moisture, work.material.glueRatio, avgGlue);
  let thinLimit = minWallThicknessM(work.material.moisture, work.material.glueRatio);
  let currentResult: StabilityResult | null = null;
  let currentSourceLabel = '当前保存造型';
  let busy = false;

  const page = el('div', { class: 'page page-stability' });
  root.appendChild(page);

  page.appendChild(el('div', { class: 'page-header' },
    el('div', {},
      el('h1', { class: 'page-title' }, `稳定性评估 · ${work.name}`),
      el('p', { class: 'page-desc' }, '基于体素距离场自动识别悬挑与薄壁：悬挑按“到下一层支撑 footprint 的水平距离”量测，薄壁按 3D 距离场脊线估计厚度；超限体素在视口中标红/橙，给出最大悬挑长度与风险清单。'),
    ),
    el('div', { class: 'header-actions' },
      el('a', { class: 'btn btn-ghost', href: `#/erosion/${encodeURIComponent(workId)}` }, icon('wind', 16), '风蚀推演'),
      el('button', { class: 'btn btn-primary', onClick: () => exportCsv() }, icon('download', 16), '导出风险清单 CSV'),
    ),
  ));

  // 控制条
  const ohSlider = rangeControl('悬挑判定限值', 0.1, 1.2, 0.01, ohLimit, 'm', (v) => { ohLimit = v; });
  const thinSlider = rangeControl('薄壁判定限值', 0.12, 0.5, 0.01, thinLimit, 'm', (v) => { thinLimit = v; });

  const sourceSel = el('select', { class: 'input' }) as HTMLSelectElement;
  sourceSel.appendChild(el('option', { value: 'current' }, '当前保存造型（编辑器/库中版本）'));
  if (latestRun) {
    latestRun.frames.forEach((f, i) => {
      sourceSel.appendChild(el('option', { value: `frame:${i}` }, `推演帧：${f.label}（稳定分 ${f.stabilityScore}）`));
    });
  } else {
    sourceSel.appendChild(el('option', { value: 'none', disabled: true }, '（暂无风蚀推演帧）'));
  }

  const analyzeBtn = el('button', { class: 'btn btn-primary', onClick: () => void runAnalysis() }, icon('shield', 16), '运行稳定性分析') as HTMLButtonElement;
  const levelBanner = el('div', { class: `level-banner level-watch`, id: 'level-banner' },
    el('span', { class: 'level-banner-icon' }, icon('warn', 22)),
    el('div', {}, el('strong', { id: 'level-title' }, '待分析'), el('p', { id: 'level-desc' }, '点击“运行稳定性分析”，计算可能需要数秒（在 Worker 中执行）。')),
  );

  const controlsCard = el('div', { class: 'card stability-controls' },
    el('div', { class: 'card-head' }, el('h2', {}, '分析参数与数据源')),
    el('div', { class: 'stability-control-grid' },
      ohSlider.wrap, thinSlider.wrap,
      el('label', { class: 'form-field' }, el('span', {}, '分析对象'), sourceSel),
      el('div', { class: 'control-actions' }, analyzeBtn),
    ),
    levelBanner,
  );
  page.appendChild(controlsCard);

  // 指标卡
  const metricGrid = el('div', { class: 'stat-grid stat-grid-5' },
    statCard('最大悬挑长度', el('span', { id: 'm-oh' }, '—'), '米', 'red'),
    statCard('最薄壁厚', el('span', { id: 'm-thin' }, '—'), '米', 'orange'),
    statCard('悬挑风险体素', el('span', { id: 'm-oh-count' }, '—'), '个', 'red'),
    statCard('薄壁风险脊点', el('span', { id: 'm-thin-count' }, '—'), '个', 'orange'),
    statCard('综合稳定评分', el('span', { id: 'm-score' }, '—'), '0-100', 'green'),
  );
  page.appendChild(metricGrid);

  // 主区：视口 + 风险表
  const viewport = el('div', { class: 'stability-viewport' },
    el('div', { class: 'vp-legend' },
      el('span', { class: 'legend-chip legend-overhang' }, '悬挑超限'),
      el('span', { class: 'legend-chip legend-thin' }, '薄壁过薄（X 光叠加）'),
      el('span', { class: 'legend-chip legend-marker' }, '最大悬挑定位'),
    ),
  );
  const viewer = new VoxelViewer(viewport);
  void viewer.setModelAsync(work.grid, work.vox, work.glue, { colorSalt: 777 + workId.length }, () => {}).then(() => viewer.frameModel());

  const riskTbody = el('tbody');
  const riskCard = el('div', { class: 'card risk-card' },
    el('div', { class: 'card-head' }, el('h2', {}, '风险清单（Top 24）'), badge('点击行可在视口定位', 'gray')),
    el('div', { class: 'table-scroll' },
      el('table', { class: 'data-table' },
        el('thead', {}, el('tr', {},
          el('th', {}, '类型'), el('th', {}, '等级'), el('th', {}, '实测'), el('th', {}, '限值'),
          el('th', {}, '位置 (x,y,z) m'), el('th', {}, '处置建议'), el('th', {}, ''),
        )),
        riskTbody,
      ),
    ),
  );

  const mainGrid = el('div', { class: 'stability-main-grid' },
    el('div', { class: 'card viewer-card' }, viewport),
    riskCard,
  );
  page.appendChild(mainGrid);

  // ---------- 分析 ----------
  async function runAnalysis(): Promise<void> {
    if (busy) return;
    busy = true;
    analyzeBtn.disabled = true;
    analyzeBtn.classList.add('btn-loading');
    const source = sourceSel.value;
    let vox = work.vox;
    let glue = work.glue;
    if (source.startsWith('frame:')) {
      const idx = Number(source.split(':')[1]);
      const f = latestRun?.frames[idx];
      if (f) {
        vox = f.vox;
        currentSourceLabel = f.label;
        viewer.setModelSync(work.grid, f.vox, work.glue, { wet: f.wet, colorSalt: 777 + workId.length });
      }
    } else {
      currentSourceLabel = '当前保存造型';
    }
    setBanner('watch', '分析中…', 'Worker 正在计算距离场与风险清单，界面仍可旋转视角。');
    try {
      const res = await simClient.analyze(vox, glue, work.grid, work.material, {
        overhangLimitM: ohLimit, thinLimitM: thinLimit,
      });
      currentResult = res;
      viewer.setFlags(res.flags, work.grid);
      renderMetrics(res);
      renderRiskTable(res.items);
      renderBanner(res);
      // 持久化分析记录（仅当前造型来源入库，供交底页使用）
      if (source === 'current') {
        const { flags: flagsBuf, ...metrics } = res;
        const rec: AnalysisRecord = {
          id: `analysis-${Date.now().toString(36)}`,
          workId, createdAt: Date.now(), source: 'current',
          metrics, flags: flagsBuf,
        };
        void idb.putAnalysis(rec).catch(() => {});
      }
      if (res.overhangTip) {
        viewer.setMarker(voxelWorld(work.grid, res.overhangTip));
      }
      toast(`分析完成：评分 ${res.score}（${levelText(res.level)}），风险项 ${res.items.length}`, res.level === 'safe' ? 'ok' : 'warn', 4200);
    } catch (e) {
      setBanner('danger', '分析失败', e instanceof Error ? e.message : String(e));
      toast('稳定性分析失败', 'err');
    } finally {
      busy = false;
      analyzeBtn.disabled = false;
      analyzeBtn.classList.remove('btn-loading');
    }
  }

  function renderMetrics(r: StabilityResult): void {
    const set = (id: string, t: string) => { const n = document.getElementById(id); if (n) n.textContent = t; };
    set('m-oh', `${r.maxOverhangM.toFixed(2)}`);
    set('m-thin', r.thinMinM > 0 ? r.thinMinM.toFixed(2) : '—');
    set('m-oh-count', r.overhangCount.toLocaleString());
    set('m-thin-count', r.thinCount.toLocaleString());
    const score = document.getElementById('m-score');
    if (score) {
      score.textContent = String(r.score);
      score.style.color = r.level === 'safe' ? '#2e9e63' : r.level === 'watch' ? '#d98a16' : '#d43d2a';
    }
  }

  function renderBanner(r: StabilityResult): void {
    if (r.level === 'safe') {
      setBanner('safe', `稳定性良好（${r.score} 分）`, `数据源：${currentSourceLabel}。最大悬挑 ${r.maxOverhangM.toFixed(2)}m（限值 ${r.overhangLimitM.toFixed(2)}m），最薄壁厚 ${r.thinMinM.toFixed(2)}m（限值 ${r.thinLimitM.toFixed(2)}m）。`);
    } else if (r.level === 'watch') {
      setBanner('watch', `存在需关注的几何风险（${r.score} 分）`, `数据源：${currentSourceLabel}。检测到悬挑 ${r.overhangCount.toLocaleString()} 体素、薄壁脊点 ${r.thinCount.toLocaleString()}；建议按风险清单加固并在交底中明确支撑措施。`);
    } else {
      setBanner('danger', `高风险：可能发生坍塌（${r.score} 分）`, `数据源：${currentSourceLabel}。悬挑/薄壁超限严重，去年三座作品倒塌即对应此工况；开工前必须修改造型或强制加固。`);
    }
  }

  function setBanner(level: 'safe' | 'watch' | 'danger', title: string, desc: string): void {
    levelBanner.className = `level-banner level-${level}`;
    const t = document.getElementById('level-title'); if (t) t.textContent = title;
    const d = document.getElementById('level-desc'); if (d) d.textContent = desc;
  }

  function renderRiskTable(items: RiskItem[]): void {
    riskTbody.innerHTML = '';
    if (!items.length) {
      riskTbody.appendChild(el('tr', {}, el('td', { colspan: 7, class: 'empty-cell' }, '未发现超过限值的悬挑/薄壁；可调整限值或切换推演帧复查。')));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const it of items) {
      const row = el('tr', { class: `risk-row risk-${it.severity}`, onClick: () => {
        viewer.setMarker(it.world);
        viewer.focusOn(it.world, it.kind === 'overhang' ? 2.6 : 1.8);
      } });
      row.appendChild(el('td', {}, it.kind === 'overhang' ? badge('悬挑', 'red') : badge('薄壁', 'orange')));
      row.appendChild(el('td', {}, badge(severityText(it.severity), it.severity === 'high' ? 'red' : it.severity === 'medium' ? 'orange' : 'gray')));
      row.appendChild(el('td', { class: 'cell-strong' }, `${it.valueM.toFixed(2)} m`));
      row.appendChild(el('td', { class: 'cell-muted' }, `${it.limitM.toFixed(2)} m`));
      row.appendChild(el('td', { class: 'cell-mono' }, `${it.world[0].toFixed(2)}, ${it.world[1].toFixed(2)}, ${it.world[2].toFixed(2)}`));
      row.appendChild(el('td', { class: 'cell-wrap' }, it.suggestion));
      row.appendChild(el('td', {}, el('button', {
        class: 'btn btn-ghost btn-sm',
        onClick: (e: MouseEvent) => { e.stopPropagation(); viewer.setMarker(it.world); viewer.focusOn(it.world, 2.2); },
      }, icon('eye', 14), '定位')));
      frag.appendChild(row);
    }
    riskTbody.appendChild(frag);
  }

  function exportCsv(): void {
    if (!currentResult) { toast('请先运行分析', 'warn'); return; }
    const head = '类型,等级,实测值(m),限值(m),X(m),Y(m),Z(m),处置建议\n';
    const rows = currentResult.items.map((it) => [
      it.kind === 'overhang' ? '悬挑' : '薄壁', severityText(it.severity),
      it.valueM, it.limitM, it.world[0].toFixed(3), it.world[1].toFixed(3), it.world[2].toFixed(3),
      `"${it.suggestion.replace(/"/g, '""')}"`,
    ].join(',')).join('\n');
    const summary = `作品,${work.name}\n分析时间,${formatDate(Date.now())}\n数据源,${currentSourceLabel}\n评分,${currentResult.score}\n等级,${currentResult.level}\n最大悬挑(m),${currentResult.maxOverhangM}\n最薄壁厚(m),${currentResult.thinMinM}\n\n`;
    downloadText(`${work.name}-稳定性风险清单.csv`, '﻿' + summary + head + rows, 'text/csv;charset=utf-8');
    toast('风险清单 CSV 已导出', 'ok');
  }

  // 首次自动分析
  void runAnalysis();

  return () => { viewer.dispose(); };
}

function rangeControl(label: string, min: number, max: number, step: number, value: number, unit: string, onInput: (v: number) => void) {
  // 复用 sliderRow 的结构但返回 wrap
  const wrap = el('label', { class: 'slider-row slider-row-vertical' },
    el('span', { class: 'slider-label' }, label),
  );
  const val = el('span', { class: 'slider-value' }, `${value}${unit}`);
  const input = el('input', {
    type: 'range', min, max, step, value, class: 'slider',
    onInput: () => { const v = Number(input.value); val.textContent = `${v}${unit}`; onInput(v); },
  }) as HTMLInputElement;
  wrap.appendChild(input);
  wrap.appendChild(val);
  return { wrap, input, valueLabel: val };
}

function severityText(s: RiskItem['severity']): string {
  return s === 'high' ? '高' : s === 'medium' ? '中' : '低';
}

function levelText(l: StabilityResult['level']): string {
  return l === 'safe' ? '安全' : l === 'watch' ? '关注' : '危险';
}
