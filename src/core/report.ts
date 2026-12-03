// 施工交底书 / 风险清单的导出文本生成（独立 HTML 与 Markdown）。
import type { WorkRecord, ProcessPlan, StabilityMetrics, RunRecord, ErosionResult } from './types';
import { summarizeWeather } from './weather';
import { formatDate, formatDuration } from './util';

export interface BriefingData {
  work: WorkRecord;
  plan: ProcessPlan;
  analysis: StabilityMetrics | null;
  run: RunRecord | ErosionResult | null;
  generatedAt: number;
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function occupiedCount(w: WorkRecord): number {
  let n = 0;
  for (let i = 0; i < w.vox.length; i++) if (w.vox[i]) n++;
  return n;
}

function weatherOf(d: BriefingData) {
  const seq = (d.run as RunRecord | null);
  // RunRecord 不存完整序列；优先用 work 无关的内置摘要由调用方挂在 run 上不可得，这里用 daily 估算
  if (d.run && 'daily' in d.run) {
    const daily = d.run.daily;
    const avg = daily.reduce((s, x) => s + x.speed, 0) / Math.max(1, daily.length);
    const maxGust = Math.max(...daily.map((x) => x.gust));
    const rain = daily.reduce((s, x) => s + x.rain, 0);
    const storm = daily.filter((x) => x.gust >= 14).length;
    const dirs = daily.map((x) => x.dir);
    const avgDir = Math.round(dirs.reduce((s, x) => s + x, 0) / dirs.length);
    return { avgSpeed: Math.round(avg * 10) / 10, maxGust: Math.round(maxGust * 10) / 10, totalRain: Math.round(rain * 10) / 10, stormDays: storm, dominantDir: avgDir };
  }
  return null;
}

export function buildBriefingMarkdown(d: BriefingData): string {
  const { work: w, plan, analysis, run } = d;
  const occ = occupiedCount(w);
  const ws = weatherOf(d);
  const lines: string[] = [];
  lines.push(`# 沙雕工程施工交底书 —— ${w.name}`);
  lines.push('');
  lines.push(`- 工程编号：${w.id}`);
  lines.push(`- 生成时间：${formatDate(d.generatedAt)}`);
  lines.push(`- 体素网格：${w.grid.nx}×${w.grid.ny}×${w.grid.nz}，体素边长 ${w.grid.vs}m，网格单元 ${(w.grid.nx * w.grid.ny * w.grid.nz).toLocaleString()}，实沙体素 ${occ.toLocaleString()}`);
  lines.push(`- 成品尺度约：${(w.grid.nx * w.grid.vs).toFixed(2)}m（宽）× ${(w.grid.ny * w.grid.vs).toFixed(2)}m（高）× ${(w.grid.nz * w.grid.vs).toFixed(2)}m（深）`);
  lines.push('');
  lines.push('## 一、沙料工艺参数');
  lines.push('');
  lines.push('| 参数 | 设计值 | 控制要求 |');
  lines.push('| --- | --- | --- |');
  lines.push(`| 含水率 | ${w.material.moisture}% | 允许 ±1.5%，手捏成团落地散开 |`);
  lines.push(`| 粒径 d50 | ${w.material.particleSize} mm | 级配均匀，含泥量低 |`);
  lines.push(`| 加胶比例 | ${w.material.glueRatio}% | 胶液分批喷洒、翻拌均匀、闷料 2h |`);
  lines.push(`| 湿堆积密度 | ${w.material.density} t/m³ | 分层压实度 ≥92% |`);
  lines.push('');
  lines.push('## 二、施工工序');
  lines.push('');
  for (const s of plan.steps) {
    lines.push(`### ${s.id} ${s.title}（${s.phase}，约 ${s.minutes} 分钟）`);
    lines.push(`${s.detail}`);
    lines.push(`- 资源配置：${s.resource}`);
    lines.push(`- 验收标准：${s.check}`);
    lines.push('');
  }
  lines.push('## 三、分层夯实参数');
  lines.push('');
  lines.push(`分层厚度 ${plan.liftM}m（${plan.liftVox} 个体素），标准模板段长 ${plan.panelLenM}m。`);
  lines.push('');
  lines.push('| 层 | 标高(m) | 方量(m³) | 用沙(t) | 周长(m) | 模板段 | 夯实遍数 | 含水区间% |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const l of plan.layers) {
    lines.push(`| L${l.layer + 1} | ${l.yBottomM}–${l.yTopM} | ${l.volumeM3} | ${l.sandT} | ${l.perimeterM} | ${l.panelCount} | ${l.passes} | ${l.moistureLow}~${l.moistureHigh} |`);
  }
  lines.push('');
  lines.push(`## 四、模板拆除顺序（共 ${plan.removal.length} 工位）`);
  lines.push('');
  lines.push('原则：后支先拆、自上而下、同层对称间隔、先检查后拆除；遇开裂/变形立即停止并支撑。');
  lines.push('');
  lines.push('| 顺序 | 模板编号 | 层 | 方位 | 拆除规则 | 前置条件 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const r of plan.removal) {
    lines.push(`| ${r.seq} | ${r.panelId} | L${r.layer + 1} | ${sideCn(r.side)} | ${r.rule} | ${r.prereq} |`);
  }
  lines.push('');
  lines.push('## 五、风蚀推演结论（60 天）');
  lines.push('');
  if (run && 'frames' in run) {
    const fp = 'configFingerprint' in run ? run.configFingerprint : run.fingerprint;
    lines.push(`- 引擎：${run.engine}；随机种子：${run.seed}；配置指纹：${fp}`);
    lines.push(`- 计算耗时：${formatDuration(run.durationMs)}；终态哈希：${run.finalHash}`);
    if (ws) lines.push(`- 序列统计：平均风速 ${ws.avgSpeed} m/s，最大阵风 ${ws.maxGust} m/s，总降雨 ${ws.totalRain} mm，大风日 ${ws.stormDays} 天，平均来向 ${ws.dominantDir}°。`);
    lines.push('');
    lines.push('| 周帧 | 第几天 | 实沙体素 | 累计损失 | 最大悬挑(m) | 最薄壁厚(m) | 稳定分 | 湿润度 | 哈希 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const f of run.frames) {
      lines.push(`| ${f.label} | ${f.day} | ${f.occupied.toLocaleString()} | ${f.removedCum.toLocaleString()} | ${f.maxOverhangM} | ${f.thinMinM} | ${f.stabilityScore} | ${f.wet} | ${f.hash.slice(0, 12)} |`);
    }
  } else {
    lines.push('（尚未运行风蚀推演；请在“风蚀推演”页运行后重新导出交底书。）');
  }
  lines.push('');
  lines.push('## 六、稳定性评估与风险清单');
  lines.push('');
  if (analysis) {
    lines.push(`- 综合评分：**${analysis.score}/100（${levelCn(analysis.level)}）**；最大悬挑 **${analysis.maxOverhangM}m**（限值 ${analysis.overhangLimitM}m）；最薄壁厚 **${analysis.thinMinM}m**（限值 ${analysis.thinLimitM}m）。`);
    lines.push(`- 悬挑风险体素 ${analysis.overhangCount.toLocaleString()} 个，薄壁风险脊点 ${analysis.thinCount.toLocaleString()} 个。`);
    lines.push('');
    lines.push('| 类型 | 等级 | 实测 | 限值 | 位置(m) | 处置建议 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const it of analysis.items) {
      lines.push(`| ${it.kind === 'overhang' ? '悬挑' : '薄壁'} | ${sevCn(it.severity)} | ${it.valueM}m | ${it.limitM}m | (${it.world.map((x) => x.toFixed(2)).join(', ')}) | ${it.suggestion} |`);
    }
  } else {
    lines.push('（暂无稳定性分析结果；请在“稳定性”页运行分析后重新导出。）');
  }
  lines.push('');
  lines.push('## 七、安全与应急要求');
  lines.push('');
  for (const n of plan.notes) lines.push(`- ${n}`);
  lines.push('');
  lines.push('## 八、交底签署');
  lines.push('');
  lines.push('交底人（技术负责人）：________________　　被交底班组负责人：________________');
  lines.push('');
  lines.push(`日期：${formatDate(d.generatedAt).slice(0, 10)}　　监理/主办方确认：________________`);
  lines.push('');
  return lines.join('\n');
}

export function buildBriefingHtml(d: BriefingData): string {
  const md = buildBriefingMarkdown(d);
  // 轻量 markdown -> HTML（仅覆盖本生成器使用的语法）
  const body = markdownToHtml(md);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<title>施工交底书 - ${esc(d.work.name)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body { font-family: "Microsoft YaHei","Segoe UI",sans-serif; color:#1f2a44; line-height:1.6; margin:0; background:#f4f6fa; }
  .doc { max-width: 900px; margin: 0 auto; background:#fff; padding: 40px 48px; }
  h1 { font-size: 26px; text-align:center; margin: 0 0 6px; color:#16233f; }
  h2 { font-size: 18px; margin: 26px 0 10px; padding-left:10px; border-left: 4px solid #c8862a; color:#16233f; }
  h3 { font-size: 15px; margin: 16px 0 6px; color:#2c3e60; }
  p, li { font-size: 13px; }
  table { width:100%; border-collapse: collapse; margin: 8px 0 14px; font-size: 12px; }
  th, td { border:1px solid #c9d2e2; padding: 5px 7px; text-align:left; vertical-align: top; }
  th { background:#eef2f9; font-weight:600; }
  tr:nth-child(even) td { background:#fafbfd; }
  strong { color:#b33524; }
  ul, ol { margin: 6px 0 10px; padding-left: 22px; }
  .meta-line { text-align:center; color:#6b7891; font-size:12px; margin-bottom: 18px; }
  @media print { body { background:#fff; } .doc { padding:0; max-width:none; } }
</style></head>
<body><div class="doc">
<div class="meta-line">SandScape 沙雕工坊 · 系统自动生成 · ${esc(formatDate(d.generatedAt))}</div>
${body}
</div></body></html>`;
}

function markdownToHtml(md: string): string {
  const lines = md.split('\n');
  const out: string[] = [];
  let inList = false;
  let inTable = false;
  const closeList = () => { if (inList) { out.push('</ul>'); inList = false; } };
  const closeTable = () => { if (inTable) { out.push('</table>'); inTable = false; } };
  const inline = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>');
  for (const raw of lines) {
    const line = raw;
    if (line.startsWith('|')) {
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c.replace(/\s/g, '')))) continue;
      if (!inTable) { closeList(); out.push('<table>'); inTable = true; out.push('<thead><tr>' + cells.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>'); }
      else out.push('<tr>' + cells.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>');
      continue;
    }
    closeTable();
    if (line.startsWith('# ')) { closeList(); out.push(`<h1>${inline(line.slice(2))}</h1>`); }
    else if (line.startsWith('## ')) { closeList(); out.push(`<h2>${inline(line.slice(3))}</h2>`); }
    else if (line.startsWith('### ')) { closeList(); out.push(`<h3>${inline(line.slice(4))}</h3>`); }
    else if (line.startsWith('- ')) { if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${inline(line.slice(2))}</li>`); }
    else if (/^\d+\.\s/.test(line)) { if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${inline(line.replace(/^\d+\.\s/, ''))}</li>`); }
    else if (line.trim() === '') { closeList(); }
    else if (line.trim()) { closeList(); out.push(`<p>${inline(line)}</p>`); }
  }
  closeList(); closeTable();
  return out.join('\n');
}

function sideCn(s: string): string { return { N: '北侧', S: '南侧', E: '东侧', W: '西侧' }[s] ?? s; }
function levelCn(l: string): string { return l === 'safe' ? '良好' : l === 'watch' ? '关注' : '危险'; }
function sevCn(s: string): string { return s === 'high' ? '高' : s === 'medium' ? '中' : '低'; }

// 供页面复用的天气摘要（序列对象可用时）
export { summarizeWeather };
