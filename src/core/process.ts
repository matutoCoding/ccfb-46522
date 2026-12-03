// 分层堆塑工序 + 模板配置 + 模板拆除顺序生成。
// 规则：分层厚度按工艺（默认 0.18m，约 3.6 个体素）；每层统计方量/用沙/周长/模板段数/夯实遍数；
// 拆模遵循“后支先拆、自上而下、同层对称间隔、先检查后拆除”的安全顺序。
import type { WorkRecord, ProcessPlan, LayerPlan, ProcessStep, FormPanel, RemovalItem } from './types';
import { compactionPasses } from './sand';
import { clamp } from './util';

export const LIFT_M = 0.18;
export const PANEL_LEN_M = 1.2;
export const PANEL_HEIGHT_M = 0.24; // 模板挡板高度略大于分层厚度

export function buildProcessPlan(work: WorkRecord): ProcessPlan {
  const g = work.grid;
  const liftVox = Math.max(2, Math.round(LIFT_M / g.vs));
  const layerCount = Math.ceil(g.ny / liftVox);
  const passes = compactionPasses(work.material.moisture, work.material.particleSize);

  const layers: LayerPlan[] = [];
  const panels: FormPanel[] = [];
  let totalMinutes = 0;

  for (let ly = 0; ly < layerCount; ly++) {
    const y0 = ly * liftVox;
    const y1 = Math.min(g.ny - 1, y0 + liftVox - 1);
    let voxCount = 0;
    let perimeterEdges = 0; // xz 平面内暴露边数（每边≈1 体素长）
    let minX = g.nx, maxX = -1, minZ = g.nz, maxZ = -1;
    for (let y = y0; y <= y1; y++) {
      for (let z = 0; z < g.nz; z++) {
        const base = g.nx * (z + g.nz * y);
        for (let x = 0; x < g.nx; x++) {
          const i = base + x;
          if (!work.vox[i]) continue;
          voxCount++;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          // 同层四邻为空 => 轮廓边
          if (x === 0 || !work.vox[i - 1]) perimeterEdges++;
          if (x === g.nx - 1 || !work.vox[i + 1]) perimeterEdges++;
          if (z === 0 || !work.vox[i - g.nx]) perimeterEdges++;
          if (z === g.nz - 1 || !work.vox[i + g.nx]) perimeterEdges++;
        }
      }
    }
    if (voxCount === 0) continue;
    const layerIndex = layers.length; // 0-based 层号（与 LayerPlan.layer 一致）
    const volumeM3 = voxCount * g.vs ** 3;
    const sandT = Math.round(volumeM3 * work.material.density * 100) / 100;
    const perimeterM = perimeterEdges * g.vs;
    // 模板段数：按周长 / 标准段长，转角各加 1 段
    const panelCount = Math.max(4, Math.ceil(perimeterM / PANEL_LEN_M) + 4);
    const moistureLow = Math.round((work.material.moisture - 1.5) * 10) / 10;
    const moistureHigh = Math.round((work.material.moisture + 1.5) * 10) / 10;

    layers.push({
      layer: layerIndex,
      yBottomM: Math.round(y0 * g.vs * 100) / 100,
      yTopM: Math.round((y1 + 1) * g.vs * 100) / 100,
      volumeM3: Math.round(volumeM3 * 100) / 100,
      sandT,
      perimeterM: Math.round(perimeterM * 100) / 100,
      panelCount,
      passes,
      moistureLow: clamp(moistureLow, 2, 22),
      moistureHigh: clamp(moistureHigh, 4, 24),
      voxCount,
    });

    // 生成模板段（沿该层包围矩形四边均分；实际按轮廓放样定位）
    const bx0 = minX * g.vs - (g.nx * g.vs) / 2;
    const bx1 = (maxX + 1) * g.vs - (g.nx * g.vs) / 2;
    const bz0 = minZ * g.vs - (g.nz * g.vs) / 2;
    const bz1 = (maxZ + 1) * g.vs - (g.nz * g.vs) / 2;
    const yMid = ((y0 + y1 + 1) / 2) * g.vs;
    const sides: Array<{ side: FormPanel['side']; len: number; cx: number; cz: number; horizontal: boolean }> = [
      { side: 'N', len: bx1 - bx0, cx: (bx0 + bx1) / 2, cz: bz0, horizontal: true },
      { side: 'S', len: bx1 - bx0, cx: (bx0 + bx1) / 2, cz: bz1, horizontal: true },
      { side: 'W', len: bz1 - bz0, cx: bx0, cz: (bz0 + bz1) / 2, horizontal: false },
      { side: 'E', len: bz1 - bz0, cx: bx1, cz: (bz0 + bz1) / 2, horizontal: false },
    ];
    for (const s of sides) {
      const n = Math.max(1, Math.round(s.len / PANEL_LEN_M));
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        const px = s.horizontal ? bx0 + t * s.len : s.cx;
        const pz = s.horizontal ? s.cz : bz0 + t * s.len;
        panels.push({
          id: `L${String(layerIndex + 1).padStart(2, '0')}-${s.side}${String(k + 1).padStart(2, '0')}`,
          layer: layerIndex,
          side: s.side,
          index: k + 1,
          lengthM: Math.round((s.len / n) * 100) / 100,
          world: [Math.round(px * 100) / 100, Math.round(yMid * 100) / 100, Math.round(pz * 100) / 100],
        });
      }
    }

    // 工时：模板安拆 + 填料 + 夯实（遍数）
    totalMinutes += panelCount * 12 + volumeM3 * (18 + passes * 10);
  }

  // ---- 拆模顺序：自上而下（层号倒序），同层按 S->N->E->W、自中部向两端对称 ----
  const removal: RemovalItem[] = [];
  let seq = 1;
  const sideOrder: FormPanel['side'][] = ['S', 'N', 'E', 'W'];
  const byLayer = new Map<number, FormPanel[]>();
  for (const p of panels) {
    if (!byLayer.has(p.layer)) byLayer.set(p.layer, []);
    byLayer.get(p.layer)!.push(p);
  }
  const layerCountReal = layers.length;
  for (let ly = layerCountReal - 1; ly >= 0; ly--) {
    const ps = byLayer.get(ly) ?? [];
    const layerPlan = layers[ly];
    // 同层对称排序：按 side 分组，每组内按距中部远近交替
    const ordered: FormPanel[] = [];
    for (const side of sideOrder) {
      const group = ps.filter((p) => p.side === side).sort((a, b) => a.index - b.index);
      const mid = (group.length + 1) / 2;
      const left = group.filter((_, idx) => idx < Math.ceil(mid - 0.5));
      const right = group.filter((_, idx) => idx >= Math.ceil(mid - 0.5));
      // 从中间一对开始，向两端交替
      const centerFirst = [...group].sort((a, b) => Math.abs(a.index - mid) - Math.abs(b.index - mid));
      ordered.push(...centerFirst);
      void left; void right;
    }
    for (const p of ordered) {
      removal.push({
        seq: seq++,
        panelId: p.id,
        layer: ly,
        side: p.side,
        rule: ly === layerCountReal - 1
          ? '顶层模板：后支先拆，先拆长边中部块、向两端对称松开'
          : '上层已完成并验收，本层按同层对称间隔拆除，保持侧向压力均衡',
        prereq: `第${ly + 1}夯层已完成 ${layerPlan.passes} 遍夯实，压实度≥92%，含水率 ${layerPlan.moistureLow}~${layerPlan.moistureHigh}%，现场监理确认`,
      });
    }
  }

  const steps = buildSteps(work, layers, passes, panels.length);
  const totalHours = Math.round((totalMinutes / 60) * 10) / 10;

  const notes = [
    `沙料参数：含水率 ${work.material.moisture}%、d50 粒径 ${work.material.particleSize}mm、加胶比例 ${work.material.glueRatio}%、湿密度 ${work.material.density} t/m³。`,
    `分层厚度 ${LIFT_M}m（${liftVox} 个体素），每层虚铺厚度控制在 0.12~0.15m，分 ${passes} 遍夯实，夯迹搭接≥1/3。`,
    '模板拆除严格按生成顺序执行：自上而下、同层对称、先松后取；拆下的模板及时清理、编号、转运，不得集中堆放在作品周边。',
    '迎风面与悬挑/薄壁区域按稳定性页标红结果优先喷胶加固，喷胶后养护≥24h 再进入下一工序。',
    '遇 12m/s 以上大风或降雨预警停止堆塑与拆模作业，已完成面覆盖防护；风蚀推演显示的大风过程日前完成加固与支撑。',
    '去年三座作品倒塌的主要诱因：干沙低胶 + 悬挑无支撑 + 风暴日风蚀掏根；本方案以材料控制、分层夯实、对称拆模与风蚀预演四项措施闭环。',
  ];

  return { liftM: LIFT_M, liftVox, panelLenM: PANEL_LEN_M, layers, steps, panels, removal, totalHours, notes };
}

function buildSteps(work: WorkRecord, layers: LayerPlan[], passes: number, removalCount: number): ProcessStep[] {
  const totalVol = layers.reduce((s, l) => s + l.volumeM3, 0);
  const totalSand = layers.reduce((s, l) => s + l.sandT, 0);
  return [
    {
      id: 'S01', phase: '施工准备', title: '场地平整与测量放线',
      detail: '清理节会场沙地，压实基底；按作品包围盒放出中心线、外轮廓控制线与高程桩，预留施工通道与堆料区。',
      minutes: 120, resource: '全站仪/水准仪、白灰、卷尺、3人', check: '轮廓尺寸偏差≤20mm，基底承载力均匀',
    },
    {
      id: 'S02', phase: '沙料制备', title: '沙料含水率与加胶调配',
      detail: `按含水率 ${work.material.moisture}%（允许±1.5%）洒水翻拌；d50 粒径 ${work.material.particleSize}mm；加胶比例 ${work.material.glueRatio}%，胶液分批喷洒并翻拌均匀，闷料 2h。`,
      minutes: 180, resource: '搅拌机/洒水车、含水率快速测定仪、胶液、5人', check: '每批测含水率，手捏成团落地散开为合格',
    },
    {
      id: 'S03', phase: '模板工程', title: '分层模板安装与定位',
      detail: `按 ${LIFT_M}m 分层高度配置标准模板段（单段长 ${PANEL_LEN_M}m、高 ${PANEL_HEIGHT_M}m），沿各层轮廓闭合支设，背楞与斜撑到位；模板内侧刷脱模剂。`,
      minutes: 240, resource: '钢/木模板、背楞、斜撑、夹具、4人', check: '模板垂直度≤3mm/m，拼缝≤2mm，支撑牢固',
    },
    {
      id: 'S04', phase: '分层堆筑', title: `分层填料与 ${passes} 遍夯实（共 ${layers.length} 层）`,
      detail: `自下而上每层虚铺 0.12~0.15m 沙料，按 ${passes} 遍夯实（夯击能量一致、搭接 1/3），每层检测压实度≥92% 后再填上一层；本作品总沙量约 ${totalSand}t、总体积 ${totalVol.toFixed(1)}m³。`,
      minutes: Math.round(layers.length * 90), resource: '电动夯/人工夯、平板振动器、压实度仪、8人', check: '每层压实度、厚度、高程三检合格并记录',
    },
    {
      id: 'S05', phase: '形体雕刻', title: '卸模后粗雕与精雕',
      detail: '按设计轮廓先粗雕出大形（预留 10~20mm 修面余量），再精雕纹理、城垛/拱券/曲面等细部；雕刻顺序自上而下，避免扰动下部未稳定沙体。',
      minutes: 480, resource: '沙雕刀、铲、刷、卷尺、样板、6人', check: '对照体素模型与样板，外形偏差≤15mm',
    },
    {
      id: 'S06', phase: '加固处理', title: '喷胶加固区域刷选与喷涂',
      detail: '按稳定性分析标红的悬挑、薄壁与迎风面，在编辑器中手动刷选加固区域；分区均匀喷胶（建议胶液用量 0.8~1.5 L/m²），悬挑底面与薄壁两侧重点喷涂。',
      minutes: 240, resource: '喷胶机、胶液、防护用品、3人', check: '喷涂区域与刷选范围一致，表面成膜、无流挂',
    },
    {
      id: 'S07', phase: '模板拆除', title: '按生成顺序对称拆除模板',
      detail: `严格按《模板拆除顺序表》${layers.length} 层共 ${removalCount} 个拆除工位执行：自上而下、同层对称、先松夹具后取板；拆除过程监测形体变化，发现开裂立即停止并支撑。`,
      minutes: 180, resource: '撬棍、夹具、转运车、4人', check: '拆除顺序交底到班组，全程无碰撞、无坍塌征兆',
    },
    {
      id: 'S08', phase: '验收与值守', title: '完工验收、风蚀监测与展出值守',
      detail: '对照施工交底与风险清单逐项验收；展期每日记录风速/降雨与表面变化，按风蚀推演周帧安排巡检；大风预警前加固并撤离周边观众。',
      minutes: 120, resource: '验收单、风速仪、巡检台账、值守2人', check: '风险清单闭环，监测记录完整，应急物资到位',
    },
  ];
}
