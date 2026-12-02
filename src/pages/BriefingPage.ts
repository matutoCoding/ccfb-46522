/**
 * 施工交底页（需求⑧）：汇总材料、工序、拆模顺序、稳定性、风蚀推演与风险清单，
 * 页面呈现为可打印交底文档；支持导出 Markdown / JSON 与浏览器打印（另存 PDF）。
 */
import { h, toast, downloadText, downloadJSON, formatNumber } from '../ui/dom';
import { app, type WorkSession } from '../app/context';
import { navigate } from '../app/router';
import { compute } from '../app/computeClient';
import { buildProcessPlan, type ProcessPlan } from '../core/processPlan';
import { analyzeStability, type StabilityReport } from '../core/stability';
import { buildBriefingMarkdown, buildBriefingJson, mergedRisks, type BriefingInput } from '../core/report';
import { WEATHER_PRESETS, weatherSummary, generateWeather } from '../core/weather';
import { db, type RunRecord } from '../core/db';
import { INNER_CELLS, VOXEL_SIZE } from '../core/grid';
import type { SimResult } from '../core/simulation';

export function mountBriefing(root: HTMLElement, workId: string): () => void {
  root.classList.add('page-briefing');
  root.innerHTML = '<div class="page-loading"><div class="spinner"></div><p>正在汇编施工交底书…</p></div>';

  let disposed = false;
  let session: WorkSession | null = null;
  let plan: ProcessPlan | null = null;
  let stability: StabilityReport | null = null;
  let sim: SimResult | null = app.latestRuns.get(workId) ?? null;
  let runRecord: RunRecord | null = null;
  let reproducible: boolean | null = app.verifyState.get(workId)?.reproducible ?? null;

  const docHost = h('div', { class: 'briefing-doc-host' });
  const actionBar = h('div', { class: 'page-action-bar briefing-actions' },
    h('button', { class: 'btn btn-primary', text: '⬇ 导出 Markdown 交底书', on: { click: () => exportMd() } }),
    h('button', { class: 'btn btn-secondary', text: '⬇ 导出 JSON 数据', on: { click: () => exportJson() } }),
    h('button', { class: 'btn btn-secondary', text: '🖨 打印 / 另存 PDF', on: { click: () => window.print() } }),
    h('button', { class: 'btn btn-ghost', text: '去风蚀推演', on: { click: () => navigate({ name: 'sim', id: workId }) } }),
    h('button', { class: 'btn btn-ghost', text: '去稳定性', on: { click: () => navigate({ name: 'stability', id: workId }) } }),
  );
  const page = h('div', { class: 'briefing-page' }, actionBar, docHost);
  root.innerHTML = '';
  root.appendChild(page);

  void (async () => {
    session = await app.openWork(workId);
    if (disposed) return;
    stability = await compute.analyze(session.field, session.material);
    if (disposed) return;
    plan = buildProcessPlan(session.field, session.material, stability);
    if (!sim) {
      const runs = await db.getRunsForWork(workId);
      runRecord = runs[0] ?? null;
      if (runRecord?.reproducible != null) reproducible = runRecord.reproducible;
    }
    if (disposed) return;
    renderDoc();
  })().catch((e) => {
    root.innerHTML = '';
    root.appendChild(h('div', { class: 'empty-state' }, h('h3', { text: '交底生成失败' }), h('p', { text: String(e) }), h('button', { class: 'btn btn-primary', text: '返回作品库', on: { click: () => navigate({ name: 'library' }) } })));
  });

  function briefingInput(): BriefingInput | null {
    if (!session || !plan || !stability) return null;
    const weather = session.customWeather ?? generateWeather(session.weatherPresetId, session.weatherSeed);
    return {
      workName: session.name,
      workDescription: session.description,
      material: session.material,
      weatherName: WEATHER_PRESETS.find((p) => p.id === session!.weatherPresetId)?.name ?? session.weatherPresetId,
      weatherSeed: session.weatherSeed,
      weather,
      plan, stability, sim, runRecord, reproducible,
      generatedAt: Date.now(),
    };
  }

  function exportMd(): void {
    const input = briefingInput();
    if (!input) { toast('报告尚未生成完成', 'warn'); return; }
    const md = buildBriefingMarkdown(input);
    const safe = session?.name.replace(/[^\w一-龥-]+/g, '_').slice(0, 40) ?? workId;
    downloadText(`施工交底书-${safe}.md`, md, 'text/markdown');
    toast('Markdown 交底书已下载', 'success');
  }
  function exportJson(): void {
    const input = briefingInput();
    if (!input) { toast('报告尚未生成完成', 'warn'); return; }
    downloadJSON(`施工交底数据-${session?.name ?? workId}.json`, buildBriefingJson(input));
    toast('JSON 数据已下载', 'success');
  }

  function renderDoc(): void {
    const input = briefingInput();
    if (!input || !session || !plan || !stability) return;
    const risks = mergedRisks(input);
    const ws = weatherSummary(input.weather);
    docHost.innerHTML = '';

    const doc = h('article', { class: 'briefing-doc' });

    // 抬头
    doc.appendChild(h('header', { class: 'doc-header' },
      h('div', { class: 'doc-brand', text: '沙铸 SAND STUDIO · 海边沙雕工程' }),
      h('h1', { text: '沙雕作品施工交底书' }),
      h('div', { class: 'doc-sub' }, `作品：${session.name}　|　生成时间：${new Date(input.generatedAt).toLocaleString('zh-CN')}　|　体素规模：${formatNumber(INNER_CELLS)}（128³，体素 ${VOXEL_SIZE * 100}cm）`),
    ));

    // 0 结论横幅
    const high = risks.filter((r) => r.level === 'high').length;
    doc.appendChild(h('section', { class: `doc-conclusion ${high > 0 ? 'has-high' : 'ok'}` },
      h('div', { class: 'doc-conclusion-score' }, h('strong', { text: String(stability.score) }), h('span', { text: '结构评分' })),
      h('div', { class: 'doc-conclusion-text' },
        h('h2', { text: high > 0 ? `开工前必须处置 ${high} 项高风险` : '当前方案风险可控，按工序施工' }),
        h('p', { text: `最大悬挑 ${stability.maxCantileverM.toFixed(2)}m；薄壁 ${formatNumber(stability.thinVoxelCount)} 体素；${sim ? `60 天推演体积损失 ${sim.summary.volumeLossPct}%、坍塌事件 ${sim.summary.collapseEvents} 次；结果哈希 ${sim.resultHash}。` : '尚未运行风蚀推演，建议先在「风蚀推演」页完成 60 天推演。'}` }),
        reproducible === true ? h('p', { class: 'rep-ok', text: '✅ 风蚀推演复现校验通过（两次重跑哈希一致）' }) : null,
      ),
    ));

    // 一、工程概况与材料
    doc.appendChild(docSection('一、工程概况与沙料配合', [
      docTable(['项目', '参数'], [
        ['作品名称', session.name],
        ['作品说明', session.description || '—'],
        ['网格 / 体素', `128×128×128 = ${formatNumber(INNER_CELLS)} 体素；单一体素 ${VOXEL_SIZE}m`],
        ['覆盖尺度', '7.68m × 7.68m × 7.68m'],
        ['展期 / 推演周期', '60 天（约两个月），每周外形快照'],
        ['沙料用量', `约 ${plan.totalSandTons.toFixed(1)} 吨（表观密度 1.6t/m³），分 ${plan.layers.length} 层、每层 ${plan.liftHeightM.toFixed(2)}m`],
        ['含水率', `${session.material.moisturePct}%（适宜 5%~8%，现场 ±1%）`],
        ['粒径', `${session.material.grainMm} mm 中细沙`],
        ['加胶比例', `${session.material.gluePct}%（拌合）+ 关键部位表面喷胶`],
        ['夯实度目标', `${(session.material.compaction * 100).toFixed(0)}%（每层 ${plan.layers[0]?.compactPasses ?? 3}~4 遍）`],
        ['沙面颜色', session.material.sandColor + '（雨后含水显著加深）'],
      ]),
    ]));

    // 二、天气与风蚀
    const windRows: Array<[string, string]> = [
      ['天气序列', `${input.weatherName}（种子 ${input.weatherSeed}，60 天确定性序列）`],
      ['风速统计', `最大 ${ws.maxSpeed}m/s，平均 ${ws.avgSpeed}m/s；大风日(≥12) ${ws.stormDays} 天`],
      ['降雨统计', `累计 ${ws.totalRain}mm，雨日 ${ws.rainyDays} 天`],
      ['主导风向', `${ws.dominantDir}°（风吹去方向）`],
    ];
    if (sim) {
      windRows.push(['推演引擎', `${sim.algoVersion}，耗时 ${sim.elapsedMs}ms（要求 < 60000ms）`]);
      windRows.push(['校验哈希', `config=${sim.configHash} / result=${sim.resultHash}`]);
      windRows.push(['推演结果', `体积 ${formatNumber(sim.summary.initialVolume)}→${formatNumber(sim.summary.finalVolume)}，损失 ${sim.summary.volumeLossPct}%；风蚀 ${formatNumber(sim.summary.erodedTotal)} 体素；坍塌 ${formatNumber(sim.summary.collapsedTotal)} 体素 / ${sim.summary.collapseEvents} 事件`]);
    }
    const windSection: HTMLElement[] = [docTable(['项目', '结论'], windRows)];
    if (sim) {
      windSection.push(h('h3', { class: 'doc-h3', text: '每周体积记录' }));
      windSection.push(docTable(['周', '天', '体积', '周损失', '最大悬挑(m)', '当日坍塌'],
        sim.weeks.map((wk, i) => {
          const prev = i === 0 ? sim.summary.initialVolume : sim.weeks[i - 1].metric.volume;
          return [
            `W${wk.week}`, String(wk.day), formatNumber(wk.metric.volume),
            i === 0 ? '—' : `${(((prev - wk.metric.volume) / prev) * 100).toFixed(1)}%`,
            wk.metric.maxCantileverM.toFixed(2), String(wk.metric.collapsed),
          ];
        })));
      if (sim.events.length) {
        windSection.push(h('h3', { class: 'doc-h3', text: '坍塌 / 断裂事件（前 12 条）' }));
        windSection.push(docTable(['天', '类型', '轴向', '长度(m)', '脱落体素', '坐标'],
          sim.events.slice(0, 12).map((e) => [
            `第${e.day}天`, e.kind === 'cantilever' ? '悬挑坍塌' : '拱跨断裂', e.axis.toUpperCase(),
            e.lengthM.toFixed(2), formatNumber(e.removedVoxels), `(${e.x},${e.y},${e.z})`,
          ])));
      }
    }
    doc.appendChild(docSection('二、天气序列与风蚀推演结论', windSection));

    // 三、稳定性
    doc.appendChild(docSection('三、结构稳定性评估（开工前）', [
      h('div', { class: 'doc-stat-row' },
        docStat(String(stability.score), '稳定评分'),
        docStat(`${stability.maxCantileverM.toFixed(2)}m`, '最大悬挑'),
        docStat(`${stability.maxSpanM.toFixed(2)}m`, '最大拱跨'),
        docStat(formatNumber(stability.thinVoxelCount), '薄壁体素'),
        docStat(`${stability.minThicknessM.toFixed(2)}m`, '最小壁厚'),
      ),
      stability.segments.length ? docTable(['类型', '长度(m)', '允许(m)', '轴向', '尖端坐标', '状态'],
        stability.segments.map((s) => [
          s.kind === 'cantilever' ? '悬挑' : s.kind === 'span' ? '拱跨' : '段',
          s.lengthM.toFixed(2), s.allowM.toFixed(2), s.axis,
          `(${s.tip.x},${s.tip.y},${s.tip.z})`, s.risk ? '超限' : '满足',
        ])) : h('p', { text: '未检出主要悬挑 / 跨空段。' }),
    ]));

    // 四、工序 + 拆模
    doc.appendChild(docSection('四、堆塑工序与模板拆除顺序', [
      h('p', { class: 'doc-note', text: `共 ${plan.steps.length} 个工序步骤、${plan.layers.length} 个夯实分层，预计总工时约 ${plan.totalEstimatedHours} 小时。完整步骤见系统「堆塑工序」页，以下为模板 / 支撑拆除顺序（现场按序勾选执行）：` }),
      docTable(['序号', '构件', '类型', '位置', '拆除规则'],
        plan.removalSequence.map((f, i) => [
          String(i + 1), `${f.id} ${f.name}`, f.kind, f.location, f.removeRule,
        ])),
      plan.glueZones.length ? h('div', {},
        h('h3', { class: 'doc-h3', text: `喷胶加固分区（合计表面约 ${plan.glueSurfaceAreaM2.toFixed(1)} m²）` }),
        docTable(['区块', '网格位置', '体素', '面积(m²)', '平均胶强'],
          plan.glueZones.slice(0, 10).map((z) => [z.id, `(${z.blockX},${z.blockY},${z.blockZ})`, formatNumber(z.voxelCount), z.surfaceAreaM2.toFixed(2), `${(z.avgStrength * 100).toFixed(0)}%`])),
      ) : h('p', { class: 'doc-note', text: '本次模型未检测到手动刷胶区域；建议对风险清单中的悬挑 / 薄壁部位补刷胶。' }),
    ]));

    // 五、风险清单
    doc.appendChild(docSection(`五、风险清单与处置（${risks.length} 项）`, [
      docTable(['编号', '等级', '类别', '风险描述', '处置建议'],
        risks.map((r) => [
          r.id,
          r.level === 'high' ? '高' : r.level === 'medium' ? '中' : '低',
          r.category,
          `${r.title} ${r.detail}`,
          r.suggestion,
        ]),
      ),
    ]));

    // 六、值守与签字
    doc.appendChild(docSection('六、施工与展期值守要求', [
      ...plan.notes.map((n) => h('p', { class: 'doc-note', text: `• ${n}` })),
      h('p', { class: 'doc-note', text: '• 现场配备风速仪与防雨覆盖材料；接到 ≥12m/s 大风预警时停止作业并检查支撑。' }),
      h('p', { class: 'doc-note', text: '• 每周固定角度拍照，与系统周外形快照对比，建立展期安全台账。' }),
      h('table', { class: 'data-table sign-table' },
        h('tbody', {},
          h('tr', {}, signCell('项目负责人'), signCell('结构 / 技术负责人'), signCell('堆塑班组长'), signCell('主办方代表')),
          h('tr', {}, h('td', { class: 'sign-blank' }), h('td', { class: 'sign-blank' }), h('td', { class: 'sign-blank' }), h('td', { class: 'sign-blank' })),
          h('tr', {}, h('td', { class: 'sign-label', text: '签字 / 日期' }), h('td', { class: 'sign-label', text: '签字 / 日期' }), h('td', { class: 'sign-label', text: '签字 / 日期' }), h('td', { class: 'sign-label', text: '签字 / 日期' })),
        )),
      h('p', { class: 'doc-disclaimer', text: '本交底书由「沙铸 · 海边沙雕设计与风蚀推演系统」依据体素模型与确定性算法自动生成，模型用于方案比选与风险预判，不替代注册结构工程师的正式计算。' }),
    ]));

    docHost.appendChild(doc);
  }

  return () => { disposed = true; };
}

function docStat(value: string, label: string): HTMLElement {
  return h('div', { class: 'doc-stat' }, h('strong', { text: value }), h('span', { text: label }));
}

function signCell(role: string): HTMLElement {
  return h('td', { class: 'sign-role', text: role });
}

function docSection(title: string, children: Array<Node | HTMLElement>): HTMLElement {
  return h('section', { class: 'doc-section' }, h('h2', { class: 'doc-h2', text: title }), ...children);
}

function docTable(headers: string[], rows: Array<Array<string | Node>>): HTMLElement {
  const table = h('table', { class: 'data-table doc-table' });
  table.appendChild(h('thead', {}, h('tr', {}, ...headers.map((x) => h('th', { text: x })))));
  const tb = h('tbody');
  for (const row of rows) {
    tb.appendChild(h('tr', {}, ...row.map((cell) => (cell instanceof Node ? h('td', {}, cell) : h('td', { text: String(cell) })))));
  }
  table.appendChild(tb);
  return h('div', { class: 'table-wrap' }, table);
}
