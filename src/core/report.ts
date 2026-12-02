/**
 * 施工交底书与风险清单生成（需求第 8 条）。
 * 汇总作品信息、沙料配合、堆塑工序、模板拆除顺序、稳定性分析与
 * 风蚀推演结论（含可复现校验和），输出 Markdown / JSON 供下载与打印。
 */
import { INNER_CELLS, VOXEL_SIZE } from './grid';
import type { SandMaterial } from './types';
import type { ProcessPlan } from './processPlan';
import type { StabilityReport } from './stability';
import type { SimResult } from './simulation';
import type { RunRecord } from './db';
import { weatherSummary } from './weather';

export interface BriefingInput {
  workName: string;
  workDescription: string;
  material: SandMaterial;
  weatherName: string;
  weatherSeed: number;
  weather: Array<{ day: number; dirDeg: number; speed: number; rainMm: number; tempC: number }>;
  plan: ProcessPlan;
  stability: StabilityReport;
  sim?: SimResult | null;
  runRecord?: RunRecord | null;
  reproducible?: boolean | null;
  generatedAt: number;
}

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 合并稳定性风险与风蚀推演风险，按等级排序 */
export function mergedRisks(input: BriefingInput) {
  const risks = [...input.stability.risks];
  const sim = input.sim;
  if (sim) {
    const s = sim.summary;
    if (s.volumeLossPct >= 8) {
      risks.push({
        id: 'R-WIND-1',
        level: s.volumeLossPct >= 15 ? 'high' : 'medium',
        category: '风蚀',
        title: `60 天风蚀体积损失 ${s.volumeLossPct}%（${s.erodedTotal.toLocaleString()} 体素）`,
        detail: `天气序列最大风速 ${s.maxSpeed}m/s、累计降雨 ${s.totalRain}mm；推演耗时 ${sim.elapsedMs}ms，结果校验和 ${sim.resultHash}。`,
        suggestion: '对迎风面与风蚀高暴露区提前喷胶；大风过程后按周快照对比复查；必要时调整朝向或设置防风网。',
      });
    }
    if (s.collapseEvents > 0) {
      const high = sim.events.filter((e) => e.kind === 'cantilever').length;
      risks.push({
        id: 'R-COLL-1',
        level: high > 0 ? 'high' : 'medium',
        category: '坍塌',
        title: `推演中发生 ${s.collapseEvents} 次结构坍塌/断裂事件（累计 ${s.collapsedTotal.toLocaleString()} 体素）`,
        detail: sim.events
          .slice(0, 6)
          .map((e) => `第${e.day}天 ${e.kind === 'cantilever' ? '悬挑' : '拱跨'} ${e.lengthM.toFixed(2)}m 段脱落 ${e.removedVoxels} 体素`)
          .join('；'),
        suggestion: '开工前必须按稳定性页标红结果修改造型或加固；承重支撑按工序计划最后拆除。',
      });
    }
  }
  const order = { high: 0, medium: 1, low: 2 } as const;
  return risks.sort((a, b) => order[a.level] - order[b.level]);
}

export function buildBriefingMarkdown(input: BriefingInput): string {
  const { plan, stability, material: mat, sim } = input;
  const risks = mergedRisks(input);
  const ws = weatherSummary(input.weather);
  const lines: string[] = [];
  const push = (s: string = '') => lines.push(s);

  push(`# 海边沙雕作品 · 施工交底书`);
  push('');
  push(`- 作品名称：**${input.workName}**`);
  push(`- 作品说明：${input.workDescription || '—'}`);
  push(`- 生成时间：${fmtTime(input.generatedAt)}`);
  push(`- 体素规模：${INNER_CELLS.toLocaleString()} 体素（128×128×128，单一体素 ${VOXEL_SIZE * 100}cm）`);
  push(`- 设计网格覆盖尺度：7.68m × 7.68m × 7.68m`);
  push(`- 展期 / 推演周期：60 天（约两个月），每周外形快照 9~10 个`);
  push('');

  push(`## 一、沙料配合要求`);
  push('');
  push('| 参数 | 设计值 | 备注 |');
  push('| --- | --- | --- |');
  push(`| 含水率 | ${mat.moisturePct}% | 适宜区间 5%~8%，现场按实测调整 ±1% |`);
  push(`| 粒径 | ${mat.grainMm} mm | 中细沙，避免过细风蚀或过粗掉粒 |`);
  push(`| 加胶比例 | ${mat.gluePct}% | 拌合胶；关键部位另做表面喷胶 |`);
  push(`| 夯实度目标 | ${(mat.compaction * 100).toFixed(0)}% | 分层夯实 ${plan.layers[0]?.compactPasses ?? 3}~4 遍/层 |`);
  push(`| 沙色 | ${mat.sandColor} | 雨后含水将明显加深 |`);
  push('');
  push(`沙料总用量约 **${plan.totalSandTons.toFixed(1)} 吨**（按表观密度 1.6t/m³ 估算），分 ${plan.layers.length} 个夯实层，每层铺料厚度 ${plan.liftHeightM.toFixed(2)}m。`);
  push('');

  push(`## 二、天气与风蚀推演结论`);
  push('');
  push(`- 天气序列：**${input.weatherName}**（种子 ${input.weatherSeed}，60 天确定性序列）`);
  push(`- 序列统计：最大风速 ${ws.maxSpeed} m/s，平均 ${ws.avgSpeed} m/s，累计降雨 ${ws.totalRain} mm，大风日（≥12m/s）${ws.stormDays} 天，雨日 ${ws.rainyDays} 天，合成主导风向 ${ws.dominantDir}°`);
  if (sim) {
    const s = sim.summary;
    push(`- 推演引擎：${sim.algoVersion}，耗时 ${sim.elapsedMs} ms（要求 ≤60000ms）`);
    push(`- 配置哈希：\`${sim.configHash}\`；结果校验和：\`${sim.resultHash}\``);
    if (input.reproducible === true) push('- 复现校验：**两次独立重跑结果校验和一致 ✅**');
    else if (input.reproducible === false) push('- 复现校验：**重跑校验和不一致 ❌（需排查）**');
    push(`- 体积变化：初始 ${s.initialVolume.toLocaleString()} 体素 → 终态 ${s.finalVolume.toLocaleString()}，损失 **${s.volumeLossPct}%**`);
    push(`- 风蚀移除 ${s.erodedTotal.toLocaleString()} 体素；结构坍塌 ${s.collapsedTotal.toLocaleString()} 体素 / ${s.collapseEvents} 次事件`);
    push(`- 终态最大悬挑 ${s.finalMaxCantileverM.toFixed(2)}m，最大跨空 ${s.finalMaxSpanM.toFixed(2)}m`);
    push('');
    push('### 每周体积记录');
    push('');
    push('| 周次 | 天数 | 体积(体素) | 周损失 |');
    push('| --- | --- | --- | --- |');
    sim.weeks.forEach((wk, i) => {
      const prev = i === 0 ? s.initialVolume : sim.weeks[i - 1].metric.volume;
      const loss = ((prev - wk.metric.volume) / prev * 100).toFixed(1);
      push(`| 第${wk.week}周 | ${wk.day} | ${wk.metric.volume.toLocaleString()} | ${i === 0 ? '—' : loss + '%'} |`);
    });
    if (sim.events.length > 0) {
      push('');
      push('### 坍塌 / 断裂事件');
      push('');
      for (const e of sim.events.slice(0, 20)) {
        push(`- 第 ${e.day} 天：${e.kind === 'cantilever' ? '悬挑段' : '拱跨段'}（${e.axis.toUpperCase()} 向，长 ${e.lengthM.toFixed(2)}m，坐标 ${e.x},${e.y},${e.z}）脱落 ${e.removedVoxels} 体素`);
      }
    }
  } else {
    push('- 本次交底尚未附带风蚀推演结果，请在「风蚀推演」页运行 60 天推演后重新导出。');
  }
  push('');

  push(`## 三、结构稳定性评估（开工前）`);
  push('');
  push(`- 稳定评分：**${stability.score} / 100**`);
  push(`- 最大悬挑长度：**${stability.maxCantileverM.toFixed(2)}m**；最大拱跨：${stability.maxSpanM.toFixed(2)}m`);
  push(`- 超限风险段：${stability.riskySegmentCount} 处；薄壁体素：${stability.thinVoxelCount.toLocaleString()}（最小壁厚约 ${stability.minThicknessM.toFixed(2)}m）`);
  push(`- 分析耗时 ${stability.analysisMs}ms（Web Worker）`);
  push('');
  if (stability.segments.length > 0) {
    push('| 类型 | 长度(m) | 允许(m) | 轴向 | 尖端体素坐标 | 状态 |');
    push('| --- | --- | --- | --- | --- | --- |');
    for (const s of stability.segments) {
      push(`| ${s.kind === 'cantilever' ? '悬挑' : s.kind === 'span' ? '拱跨' : '未知'} | ${s.lengthM.toFixed(2)} | ${s.allowM.toFixed(2)} | ${s.axis} | (${s.tip.x},${s.tip.y},${s.tip.z}) | ${s.risk ? '**超限**' : '满足'} |`);
    }
    push('');
  }

  push(`## 四、堆塑工序与模板拆除顺序`);
  push('');
  push(`计划共 ${plan.steps.length} 个工序步骤，预计总工时约 ${plan.totalEstimatedHours} 小时；${plan.layers.length} 个夯实分层。`);
  push('');
  push('### 工序流程');
  push('');
  for (const st of plan.steps) {
    push(`${st.order}. **[${st.phase}] ${st.title}**（约 ${st.durationMin} 分钟）`);
    push(`   - ${st.detail}`);
  }
  push('');
  push('### 模板 / 支撑拆除顺序（严格按序）');
  push('');
  push('| 拆除序号 | 构件 | 类型 | 位置 / 标高 | 拆除规则 |');
  push('| --- | --- | --- | --- | --- |');
  plan.removalSequence.forEach((f, i) => {
    push(`| ${i + 1} | ${f.id} ${f.name} | ${f.kind} | ${f.location} | ${f.removeRule} |`);
  });
  push('');
  if (plan.glueZones.length > 0) {
    push('### 喷胶加固分区');
    push('');
    push(`手动刷选区域合计表面约 **${plan.glueSurfaceAreaM2.toFixed(1)} m²**，主要区块：`);
    push('');
    push('| 区块 | 体素数 | 处理面积(m²) | 平均胶强 |');
    push('| --- | --- | --- | --- |');
    for (const z of plan.glueZones.slice(0, 10)) {
      push(`| ${z.id} 网格(${z.blockX},${z.blockY},${z.blockZ}) | ${z.voxelCount.toLocaleString()} | ${z.surfaceAreaM2.toFixed(2)} | ${(z.avgStrength * 100).toFixed(0)}% |`);
    }
    push('');
  }

  push(`## 五、风险清单（${risks.length} 项）`);
  push('');
  push('| 编号 | 等级 | 类别 | 风险描述 | 处置建议 |');
  push('| --- | --- | --- | --- | --- |');
  for (const r of risks) {
    const lv = r.level === 'high' ? '高' : r.level === 'medium' ? '中' : '低';
    push(`| ${r.id} | ${lv} | ${r.category} | ${r.title}；${r.detail} | ${r.suggestion} |`);
  }
  push('');

  push(`## 六、施工与值守要求`);
  push('');
  for (const n of plan.notes) push(`- ${n}`);
  push('- 现场配备风速仪与防雨覆盖材料；接到 ≥12m/s 大风预警时停止作业并检查支撑。');
  push('- 每周固定时间从同一角度拍照，与系统周外形快照对比，建立展期安全台账。');
  push('');
  push('## 七、交底签字');
  push('');
  push('| 角色 | 姓名 | 签字 | 日期 |');
  push('| --- | --- | --- | --- |');
  push('| 项目负责人 | | | |');
  push('| 结构 / 技术负责人 | | | |');
  push('| 堆塑班组长 | | | |');
  push('| 主办方代表 | | | |');
  push('');
  push('---');
  push('*本交底书由「沙铸 · 海边沙雕设计与风蚀推演系统」依据体素模型与确定性推演自动生成，模型结果用于方案比选与风险预判，不替代注册结构工程师的正式计算。*');
  return lines.join('\n');
}

/** JSON 安全的交底数据（不含体素二进制） */
export function buildBriefingJson(input: BriefingInput): unknown {
  const risks = mergedRisks(input);
  return {
    generatedAt: new Date(input.generatedAt).toISOString(),
    work: { name: input.workName, description: input.workDescription },
    voxelScale: { grid: [128, 128, 128], cells: INNER_CELLS, voxelSizeM: VOXEL_SIZE },
    material: input.material,
    weather: { preset: input.weatherName, seed: input.weatherSeed, days: input.weather },
    stability: {
      score: input.stability.score,
      maxCantileverM: input.stability.maxCantileverM,
      maxSpanM: input.stability.maxSpanM,
      riskySegmentCount: input.stability.riskySegmentCount,
      thinVoxelCount: input.stability.thinVoxelCount,
      minThicknessM: input.stability.minThicknessM,
      segments: input.stability.segments.map((s) => ({
        kind: s.kind, axis: s.axis, lengthM: s.lengthM, allowM: s.allowM, risk: s.risk,
        tip: s.tip, center: s.center, avgGlueByte: s.avgGlueByte, avgWetByte: s.avgWetByte,
      })),
    },
    process: {
      totalSandTons: input.plan.totalSandTons,
      layers: input.plan.layers,
      steps: input.plan.steps,
      removalSequence: input.plan.removalSequence,
      glueZones: input.plan.glueZones,
      glueSurfaceAreaM2: input.plan.glueSurfaceAreaM2,
      notes: input.plan.notes,
    },
    simulation: input.sim
      ? {
          algoVersion: input.sim.algoVersion,
          configHash: input.sim.configHash,
          resultHash: input.sim.resultHash,
          elapsedMs: input.sim.elapsedMs,
          reproducible: input.reproducible ?? null,
          summary: input.sim.summary,
          events: input.sim.events,
          weekly: input.sim.weeks.map((w) => ({ week: w.week, day: w.day, checksum: w.checksum, metric: w.metric })),
        }
      : input.runRecord
        ? {
            algoVersion: input.runRecord.algoVersion,
            configHash: input.runRecord.configHash,
            resultHash: input.runRecord.resultHash,
            elapsedMs: input.runRecord.elapsedMs,
            reproducible: input.runRecord.reproducible,
            summary: input.runRecord.summary,
            events: input.runRecord.events,
            weekly: input.runRecord.weekly,
          }
        : null,
    risks,
  };
}
