// 页面六：施工交底 —— 汇总作品/沙料/工序/拆模顺序/风蚀结论/稳定性风险，
// 渲染为可打印的交底书，并导出独立 HTML、Markdown 与风险清单 CSV。
import { el, icon, toast, badge } from '../ui/components';
import { idb } from '../data/db';
import { simClient } from '../data/workerClient';
import { buildProcessPlan } from '../core/process';
import { buildBriefingHtml, buildBriefingMarkdown, type BriefingData } from '../core/report';
import { downloadText, formatDate, formatDuration } from '../core/util';
import type { WorkRecord, StabilityMetrics, RunRecord, ErosionResult } from '../core/types';

export async function mountBriefing(root: HTMLElement, workId: string): Promise<() => void> {
  const loadedWork = await idb.getWork(workId);
  if (!loadedWork) {
    root.appendChild(el('div', { class: 'page' }, el('div', { class: 'empty-state' }, el('h2', {}, '作品不存在'), el('a', { class: 'btn btn-primary', href: '#/' }, '返回作品库'))));
    return () => {};
  }
  const work: WorkRecord = loadedWork;
  const plan = buildProcessPlan(work);
  const analyses = await idb.analysesForWork(workId);
  const runs = await idb.runsForWork(workId);
  let analysis: StabilityMetrics | null = analyses[0]?.metrics ?? null;
  const run: RunRecord | ErosionResult | null = runs[0] ?? null;
  const generatedAt = Date.now();

  // 没有已存分析时，后台补算一次（Worker），完成后刷新风险区
  let analysisBusy = !analysis;
  if (!analysis) {
    simClient.analyze(work.vox, work.glue, work.grid, work.material).then((r) => {
      analysis = r;
      analysisBusy = false;
      renderRiskSection();
      toast('已补算稳定性分析并写入交底书', 'ok');
    }).catch(() => { analysisBusy = false; });
  }

  const page = el('div', { class: 'page page-briefing' });
  root.appendChild(page);

  const toolbar = el('div', { class: 'briefing-toolbar no-print' },
    el('div', { class: 'briefing-toolbar-title' }, icon('doc', 18), el('strong', {}, '施工交底书')),
    el('div', { class: 'header-actions' },
      el('button', { class: 'btn btn-ghost', onClick: () => exportMd() }, icon('download', 15), '导出 Markdown'),
      el('button', { class: 'btn btn-ghost', onClick: () => exportCsv() }, icon('download', 15), '风险 CSV'),
      el('button', { class: 'btn btn-primary', onClick: () => exportHtml() }, icon('download', 15), '导出 HTML'),
      el('button', { class: 'btn btn-primary', onClick: () => window.print() }, icon('doc', 15), '打印 / PDF'),
    ),
  );
  page.appendChild(toolbar);

  const doc = el('article', { class: 'briefing-doc' });
  page.appendChild(doc);

  // ---------- 文档内容 ----------
  doc.appendChild(el('header', { class: 'briefing-head' },
    el('div', { class: 'briefing-kicker' }, '海边沙雕节 · 开工前技术交底（含结构与风蚀评估）'),
    el('h1', {}, `《${work.name}》沙雕工程施工交底书`),
    el('div', { class: 'briefing-meta-line' },
      `编号 ${work.id}　|　生成时间 ${formatDate(generatedAt)}　|　体素 ${work.grid.nx}×${work.grid.ny}×${work.grid.nz}（${work.grid.vs}m/格）`,
    ),
  ));

  // 1 工程概况
  const occ = countVox(work.vox);
  doc.appendChild(section('一、工程概况',
    el('div', { class: 'briefing-grid' },
      infoBlock('作品名称', work.name),
      infoBlock('设计尺度', `${(work.grid.nx * work.grid.vs).toFixed(2)} × ${(work.grid.ny * work.grid.vs).toFixed(2)} × ${(work.grid.nz * work.grid.vs).toFixed(2)} m`),
      infoBlock('网格单元', (work.grid.nx * work.grid.ny * work.grid.nz).toLocaleString()),
      infoBlock('实沙体素', occ.toLocaleString()),
      infoBlock('沙料密度', `${work.material.density} t/m³`),
      infoBlock('计划展期', '60 天（两个月）'),
    ),
    el('p', { class: 'briefing-p' }, work.description),
    el('div', { class: 'briefing-callout' }, icon('warn', 16), el('span', {}, '主办方要求：开工前提交结构与风蚀评估；本交底书附稳定性风险清单与 60 天风蚀推演结论，作为施工与验收依据。')),
  ));

  // 2 沙料
  doc.appendChild(section('二、沙料工艺参数',
    table(['参数', '设计值', '控制要求'], [
      ['含水率', `${work.material.moisture}%`, '允许 ±1.5%；手捏成团、落地散开；过干补洒、过湿晾晒'],
      ['粒径 d50', `${work.material.particleSize} mm`, '优选 0.15~0.35mm 洁净河沙，含泥量 <1%'],
      ['加胶比例', `${work.material.glueRatio}%`, '胶液按比例稀释后分批喷洒、翻拌均匀，闷料 ≥2h'],
      ['湿堆积密度', `${work.material.density} t/m³`, '分层夯实，压实度 ≥92%'],
      ['建议夯实遍数', `${plan.layers[0]?.passes ?? 3} 遍/层`, '夯迹搭接 ≥1/3，边角补夯'],
    ]),
  ));

  // 3 工序
  doc.appendChild(section('三、施工工序与资源',
    el('div', { class: 'briefing-steps' },
      ...plan.steps.map((s, i) => el('div', { class: 'briefing-step' },
        el('div', { class: 'briefing-step-no' }, String(i + 1)),
        el('div', {},
          el('h3', {}, `${s.id} ${s.title}`, el('span', { class: 'briefing-phase' }, s.phase)),
          el('p', {}, s.detail),
          el('p', { class: 'briefing-step-meta' }, `资源：${s.resource}　｜　验收：${s.check}　｜　参考工时 ${s.minutes} 分钟`),
        ),
      )),
    ),
  ));

  // 4 分层表
  doc.appendChild(section('四、分层夯实参数表',
    table(['层', '标高(m)', '层厚(m)', '方量(m³)', '用沙(t)', '周长(m)', '模板段', '夯实', '含水%'],
      plan.layers.map((l) => [
        `L${l.layer + 1}`, `${l.yBottomM}–${l.yTopM}`, (l.yTopM - l.yBottomM).toFixed(2),
        l.volumeM3.toFixed(2), l.sandT.toFixed(2), l.perimeterM.toFixed(1), String(l.panelCount),
        `${l.passes}遍`, `${l.moistureLow}~${l.moistureHigh}`,
      ])),
    el('p', { class: 'briefing-note' }, `分层厚度 ${plan.liftM}m（${plan.liftVox} 体素），标准模板段长 ${plan.panelLenM}m；总用沙约 ${plan.layers.reduce((s, l) => s + l.sandT, 0).toFixed(1)} t。`),
  ));

  // 5 拆模顺序
  const removalScroll = el('div', { class: 'briefing-table-scroll' },
    table(['顺序', '模板编号', '层', '方位', '拆除规则', '前置条件'],
      plan.removal.map((r) => [String(r.seq), r.panelId, `L${r.layer + 1}`, sideCn(r.side), r.rule, r.prereq]),
    ),
  );
  doc.appendChild(section('五、模板配置与拆除顺序（安全关键）',
    el('div', { class: 'briefing-callout briefing-callout-danger' }, icon('warn', 16),
      el('span', {}, `共 ${plan.panels.length} 个模板段、${plan.removal.length} 个拆除工位。严格按序号执行：后支先拆、自上而下、同层对称间隔；每拆一块观察 5 分钟，出现裂缝/变形立即停止并回撑。`)),
    removalScroll,
  ));

  // 6 风蚀结论
  const windSection = section('六、60 天风蚀推演结论', el('div', { id: 'briefing-wind-body' }));
  doc.appendChild(windSection);
  renderWindBody();

  // 7 稳定性风险
  const riskSection = section('七、稳定性评估与风险清单', el('div', { id: 'briefing-risk-body' },
    analysisBusy ? el('div', { class: 'briefing-loading' }, el('span', { class: 'spinner spinner-sm' }), ' 正在 Worker 中计算稳定性…') : null,
  ));
  doc.appendChild(riskSection);
  renderRiskSection();

  // 8 安全要点 + 签署
  doc.appendChild(section('八、安全与应急要求',
    el('ul', { class: 'briefing-notes' }, ...plan.notes.map((n) => el('li', {}, n))),
    el('div', { class: 'briefing-sign' },
      el('div', {}, '交底人（技术负责人）：________________'),
      el('div', {}, '被交底班组负责人：________________'),
      el('div', {}, `交底日期：${formatDate(generatedAt).slice(0, 10)}`),
      el('div', {}, '监理 / 主办方确认：________________'),
    ),
  ));

  function briefingData(): BriefingData {
    return { work, plan, analysis, run, generatedAt };
  }
  function exportHtml(): void {
    downloadText(`${work.name}-施工交底书.html`, buildBriefingHtml(briefingData()), 'text/html;charset=utf-8');
    toast('HTML 交底书已导出（可直接浏览器打开/打印）', 'ok');
  }
  function exportMd(): void {
    downloadText(`${work.name}-施工交底书.md`, buildBriefingMarkdown(briefingData()), 'text/markdown;charset=utf-8');
    toast('Markdown 交底书已导出', 'ok');
  }
  function exportCsv(): void {
    if (!analysis) { toast('稳定性分析尚未完成，请稍候', 'warn'); return; }
    const head = '类型,等级,实测值(m),限值(m),X,Y,Z,处置建议\n';
    const rows = analysis.items.map((it) => [
      it.kind === 'overhang' ? '悬挑' : '薄壁', sevCn(it.severity), it.valueM, it.limitM,
      it.world.map((x) => x.toFixed(3)).join(','), `"${it.suggestion.replace(/"/g, '""')}"`,
    ].join(',')).join('\n');
    downloadText(`${work.name}-风险清单.csv`, '﻿' + head + rows, 'text/csv;charset=utf-8');
    toast('风险清单 CSV 已导出', 'ok');
  }

  function renderWindBody(): void {
    const body = document.getElementById('briefing-wind-body');
    if (!body) return;
    body.innerHTML = '';
    if (!run) {
      body.appendChild(el('p', { class: 'briefing-p' }, '该作品尚未运行风蚀推演。请在“风蚀推演”页选择天气序列并运行 60 天推演后，本交底书将自动包含周帧结论与哈希。'));
      return;
    }
    const ws = run.daily ? summarizeDaily(run.daily) : null;
    const headCards = el('div', { class: 'briefing-grid' },
      infoBlock('推演引擎', run.engine),
      infoBlock('随机种子', String(run.seed)),
      infoBlock('计算耗时', formatDuration(run.durationMs)),
      infoBlock('终态哈希', run.finalHash.slice(0, 20)),
      ...(ws ? [
        infoBlock('平均风速', `${ws.avgSpeed} m/s`),
        infoBlock('最大阵风', `${ws.maxGust} m/s`),
        infoBlock('总降雨', `${ws.totalRain} mm`),
        infoBlock('大风日', `${ws.stormDays} 天`),
      ] : []),
    );
    body.appendChild(headCards);
    body.appendChild(table(
      ['周帧', '第几天', '实沙体素', '累计损失', '最大悬挑 m', '最薄壁厚 m', '稳定分', '湿润度', '帧哈希'],
      run.frames.map((f) => [
        f.label, String(f.day), f.occupied.toLocaleString(), f.removedCum.toLocaleString(),
        f.maxOverhangM.toFixed(2), f.thinMinM.toFixed(2),
        String(f.stabilityScore), String(f.wet), f.hash.slice(0, 12),
      ]),
    ));
    const totalLost = run.daily.reduce((s, d) => s + d.removed + d.collapsed, 0);
    const fp = 'configFingerprint' in run ? run.configFingerprint : run.fingerprint;
    body.appendChild(el('p', { class: 'briefing-note' },
      `60 天累计风蚀/坍塌损失 ${totalLost.toLocaleString()} 体素；推演配置指纹 ${fp}，同种子同序列可逐帧复现（风蚀页提供哈希比对）。`));
  }

  function renderRiskSection(): void {
    const body = document.getElementById('briefing-risk-body');
    if (!body) return;
    body.innerHTML = '';
    if (!analysis) {
      body.appendChild(el('p', { class: 'briefing-p' }, '稳定性分析计算中，完成后自动填充。'));
      return;
    }
    const levelTone = analysis.level === 'safe' ? 'green' : analysis.level === 'watch' ? 'orange' : 'red';
    body.appendChild(el('div', { class: 'briefing-risk-head' },
      badge(`综合评分 ${analysis.score} / 100 · ${levelCn(analysis.level)}`, levelTone as 'green' | 'orange' | 'red'),
      el('span', { class: 'briefing-note' },
        `最大悬挑 ${analysis.maxOverhangM.toFixed(2)}m（限值 ${analysis.overhangLimitM.toFixed(2)}m）；最薄壁厚 ${analysis.thinMinM.toFixed(2)}m（限值 ${analysis.thinLimitM.toFixed(2)}m）；悬挑风险体素 ${analysis.overhangCount.toLocaleString()}，薄壁脊点 ${analysis.thinCount.toLocaleString()}。`),
    ));
    body.appendChild(table(
      ['类型', '等级', '实测', '限值', '位置 (x,y,z) m', '处置建议'],
      analysis.items.map((it) => [
        it.kind === 'overhang' ? '悬挑' : '薄壁', sevCn(it.severity),
        `${it.valueM} m`, `${it.limitM} m`, it.world.map((x) => x.toFixed(2)).join(', '), it.suggestion,
      ]),
    ));
    if (analysis.level !== 'safe') {
      body.appendChild(el('div', { class: 'briefing-callout briefing-callout-danger' }, icon('warn', 16),
        el('span', {}, '开工前必须闭环上述风险：悬挑加临时支撑/拉结、薄壁加厚或局部喷胶；大风过程日前完成加固。该清单与稳定性页 3D 红标一一对应。')));
    }
  }

  return () => { /* 无 WebGL 资源；Worker 分析为独立客户端任务 */ };
}

// ---------- 文档小部件 ----------
function section(title: string, ...children: ChildNode[]): HTMLElement {
  return el('section', { class: 'briefing-section' }, el('h2', { class: 'briefing-h2' }, title), ...children);
}

function infoBlock(k: string, v: string): HTMLElement {
  return el('div', { class: 'briefing-info' }, el('div', { class: 'briefing-info-k' }, k), el('div', { class: 'briefing-info-v' }, v));
}

function table(head: string[], rows: string[][]): HTMLElement {
  return el('div', { class: 'briefing-table-wrap' },
    el('table', { class: 'briefing-table' },
      el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))),
      el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, c))))),
    ),
  );
}

function countVox(vox: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < vox.length; i++) if (vox[i]) n++;
  return n;
}

function summarizeDaily(daily: Array<{ speed: number; gust: number; rain: number; dir: number }>) {
  const n = Math.max(1, daily.length);
  return {
    avgSpeed: (daily.reduce((s, x) => s + x.speed, 0) / n).toFixed(1),
    maxGust: Math.max(...daily.map((x) => x.gust)).toFixed(1),
    totalRain: daily.reduce((s, x) => s + x.rain, 0).toFixed(0),
    stormDays: daily.filter((x) => x.gust >= 14).length,
  };
}

function sideCn(s: string): string { return { N: '北侧', S: '南侧', E: '东侧', W: '西侧' }[s] ?? s; }
function levelCn(l: string): string { return l === 'safe' ? '良好' : l === 'watch' ? '关注' : '危险'; }
function sevCn(s: string): string { return s === 'high' ? '高' : s === 'medium' ? '中' : '低'; }
