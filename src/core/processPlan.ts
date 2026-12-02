/**
 * 堆塑工序计划生成（需求第 3、6、8 条）。
 *
 * 依据体素场分层统计 + 稳定性分析出的悬挑 / 拱跨段 + 喷胶掩码，生成：
 *  - 分层记录（每层 2 体素 = 0.12m 铺料厚度，体积 / 沙料方量 / 夯实遍数）；
 *  - 全流程工序步骤（准备 → 拌料 → 分层堆筑夯实 → 支模 → 雕刻 → 喷胶 → 拆模 → 验收）；
 *  - 模板 / 支撑台账与严格拆除顺序（后支先拆、承重最后）；
 *  - 手动喷胶分区统计（粗网格区块 + 处理面积）。
 */
import { GRID_N as N, VOXEL_SIZE, CELLS, SX, Z_OFF } from './grid';
import type { FieldArrays, SandMaterial } from './types';
import type { StabilityReport } from './stability';

export const LIFT_VOX = 2; // 每层 0.12 m
export const LIFT_HEIGHT_M = LIFT_VOX * VOXEL_SIZE;
const SAND_DENSITY_T = 1.6; // 夯实沙表观密度 吨/m³

export type StepPhase = '准备' | '拌料' | '分层堆筑' | '支模' | '雕刻修形' | '喷胶加固' | '模板拆除' | '验收交底';

export interface ProcessStep {
  order: number;
  phase: StepPhase;
  title: string;
  detail: string;
  layerIndex?: number;
  durationMin: number;
}

export type FormKind = '分层侧模' | '拱架模板' | '悬挑支撑' | '薄壁夹具';

export interface FormworkItem {
  id: string;
  kind: FormKind;
  name: string;
  layerIndex: number;
  location: string;
  erectOrder: number;
  removeOrder: number;
  removeRule: string;
  status?: 'pending' | 'done';
}

export interface GlueZone {
  id: string;
  blockX: number; blockY: number; blockZ: number;
  voxelCount: number;
  surfaceAreaM2: number;
  avgStrength: number; // 0..1
}

export interface LayerInfo {
  index: number;
  y0: number;
  y1: number;
  heightM: number;
  solidVox: number;
  volumeM3: number;
  sandTons: number;
  compactPasses: number;
}

export interface ProcessPlan {
  liftVox: number;
  liftHeightM: number;
  layers: LayerInfo[];
  steps: ProcessStep[];
  formworks: FormworkItem[];
  /** 按拆除先后排序的模板 / 支撑清单 */
  removalSequence: FormworkItem[];
  glueZones: GlueZone[];
  glueSurfaceAreaM2: number;
  totalSandTons: number;
  totalEstimatedHours: number;
  notes: string[];
}

const BLOCK = 32; // 喷胶统计粗区块（32 体素 ≈ 1.92m）

export function buildProcessPlan(
  field: FieldArrays,
  mat: SandMaterial,
  report?: StabilityReport | null,
): ProcessPlan {
  const occ = field.occ;
  const glue = field.glue;

  // ---- 分层统计 ----
  const maxY = (() => {
    for (let y = N - 1; y >= 0; y--) {
      for (let z = 0; z < N; z++) {
        for (let x = 0; x < N; x++) {
          const i = x + 1 + SX * (y + 1 + SX * (z + 1));
          if (occ[i] === 1) return y;
        }
      }
    }
    return -1;
  })();

  const layers: LayerInfo[] = [];
  const layerCount = Math.max(1, Math.ceil((maxY + 1) / LIFT_VOX));
  let totalVox = 0;
  for (let li = 0; li < layerCount; li++) {
    const y0 = li * LIFT_VOX;
    const y1 = Math.min(N - 1, y0 + LIFT_VOX - 1);
    let cnt = 0;
    for (let y = y0; y <= y1; y++) {
      for (let z = 0; z < N; z++) {
        const base = 1 + SX * (y + 1 + SX * (z + 1));
        for (let x = 0; x < N; x++) if (occ[base + x] === 1) cnt++;
      }
    }
    if (cnt === 0 && li > 0) continue;
    totalVox += cnt;
    const volumeM3 = cnt * VOXEL_SIZE ** 3;
    layers.push({
      index: layers.length,
      y0, y1,
      heightM: (y1 - y0 + 1) * VOXEL_SIZE,
      solidVox: cnt,
      volumeM3: Math.round(volumeM3 * 1000) / 1000,
      sandTons: Math.round(volumeM3 * SAND_DENSITY_T * 100) / 100,
      compactPasses: mat.compaction >= 0.9 ? 4 : 3,
    });
  }
  const totalSandTons = Math.round(totalVox * VOXEL_SIZE ** 3 * SAND_DENSITY_T * 100) / 100;

  // ---- 喷胶分区统计 ----
  const zoneMap = new Map<string, GlueZone & { gSum: number }>();
  let glueSurfaceVox = 0;
  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      const base = 1 + SX * (y + 1 + SX * (z + 1));
      for (let x = 0; x < N; x++) {
        const i = base + x;
        const g = glue[i];
        if (g < 40) continue;
        // 仅统计暴露表面（至少一个空邻居）
        const exposed =
          occ[i - 1] !== 1 || occ[i + 1] !== 1 ||
          occ[i - SX] !== 1 || occ[i + SX] !== 1 ||
          occ[i - Z_OFF] !== 1 || occ[i + Z_OFF] !== 1;
        if (!exposed) continue;
        glueSurfaceVox++;
        const bx = Math.floor(x / BLOCK), by = Math.floor(y / BLOCK), bz = Math.floor(z / BLOCK);
        const key = `${bx},${by},${bz}`;
        let zone = zoneMap.get(key);
        if (!zone) {
          zone = {
            id: `G-${zoneMap.size + 1}`, blockX: bx, blockY: by, blockZ: bz,
            voxelCount: 0, surfaceAreaM2: 0, avgStrength: 0, gSum: 0,
          };
          zoneMap.set(key, zone);
        }
        zone.voxelCount++;
        zone.gSum += g;
      }
    }
  }
  const glueZones = [...zoneMap.values()]
    .map((z) => ({
      id: z.id, blockX: z.blockX, blockY: z.blockY, blockZ: z.blockZ,
      voxelCount: z.voxelCount,
      surfaceAreaM2: Math.round(z.voxelCount * VOXEL_SIZE * VOXEL_SIZE * 100) / 100,
      avgStrength: Math.round((z.gSum / z.voxelCount / 255) * 100) / 100,
    }))
    .sort((a, b) => b.voxelCount - a.voxelCount)
    .slice(0, 16);
  const glueSurfaceAreaM2 = Math.round(glueSurfaceVox * VOXEL_SIZE * VOXEL_SIZE * 100) / 100;

  // ---- 模板 / 支撑台账 ----
  const formworks: FormworkItem[] = [];
  let fId = 1;
  const addForm = (f: Omit<FormworkItem, 'id' | 'erectOrder' | 'removeOrder'>, erect: number, remove: number): void => {
    formworks.push({ ...f, id: `FM-${String(fId++).padStart(2, '0')}`, erectOrder: erect, removeOrder: remove });
  };

  // 分层侧模：每层一套周转套模（支设顺序自下而上 = 层号递增）
  layers.forEach((ly, i) => {
    addForm(
      {
        kind: '分层侧模',
        name: `第 ${ly.index + 1} 层套模（y ${ly.y0}-${ly.y1} 体素，${ly.heightM.toFixed(2)}m）`,
        layerIndex: ly.index,
        location: `标高 ${(ly.y0 * VOXEL_SIZE).toFixed(2)}~${((ly.y1 + 1) * VOXEL_SIZE).toFixed(2)}m 外圈`,
        removeRule: '该层铺料、含水率复检与夯实完成并修出轮廓后，方可松动；周转至上层使用',
      },
      i + 1,
      1000 + (layers.length - i), // 拆除排序占位：先拆顶层（层号大）
    );
  });

  // 稳定性分析出的风险段 -> 拱架 / 悬挑支撑 / 薄壁夹具
  const risky = report?.riskySegments ?? [];
  let supportErectBase = layers.length + 1;
  risky.slice(0, 10).forEach((s, idx) => {
    const layerIndex = Math.floor(s.center.y / LIFT_VOX);
    if (s.kind === 'span') {
      addForm(
        {
          kind: '拱架模板',
          name: `${s.axis.toUpperCase()} 向拱跨模板（跨长 ${s.lengthM.toFixed(2)}m）`,
          layerIndex,
          location: `体素中心 (${s.center.x},${s.center.y},${s.center.z})，世界坐标约 (${s.world.wx.toFixed(1)},${s.world.wy.toFixed(1)},${s.world.wz.toFixed(1)})m`,
          removeRule: '拱架为承重模板：分层夯实全部完成、雕刻修形结束且喷胶固化 ≥24h 后，对称分段卸落，先跨中后拱脚',
        },
        supportErectBase + idx,
        2000 + idx, // 承重件最后拆
      );
    } else if (s.kind === 'cantilever') {
      addForm(
        {
          kind: '悬挑支撑',
          name: `悬挑部位支撑（挑长 ${s.lengthM.toFixed(2)}m，允许 ${s.allowM.toFixed(2)}m）`,
          layerIndex,
          location: `尖端体素 (${s.tip.x},${s.tip.y},${s.tip.z})，轴向 ${s.axis.toUpperCase()}`,
          removeRule: '悬挑支撑为承重件：喷胶固化 ≥24h 且预报无 ≥12m/s 大风后，由外向内分段卸载拆除，严禁先拆根部',
        },
        supportErectBase + idx,
        2100 + idx,
      );
    }
  });
  if ((report?.thinVoxelCount ?? 0) > 0) {
    addForm(
      {
        kind: '薄壁夹具',
        name: `薄壁区域定型夹具（${report!.thinVoxelCount.toLocaleString()} 体素）`,
        layerIndex: Math.floor((report?.segments[0]?.center.y ?? 20) / LIFT_VOX),
        location: '检出薄壁 / 细脊区域两侧',
        removeRule: '薄壁喷胶固化后拆除夹具，拆除时避免侧向碰撞',
      },
      supportErectBase + 20,
      1500, // 早于承重拱架、晚于侧模
    );
  }

  // 拆除顺序：removeOrder 升序 -> 侧模（顶到底）-> 薄壁夹具 -> 拱架/悬挑支撑
  const removalSequence = [...formworks].sort((a, b) => a.removeOrder - b.removeOrder);
  // 重排为连续序号仅用于展示，保留规则文案
  removalSequence.forEach((f, i) => {
    f.removeOrder = i + 1;
  });

  // ---- 工序步骤 ----
  const steps: ProcessStep[] = [];
  let order = 1;
  const push = (phase: StepPhase, title: string, detail: string, durationMin: number, layerIndex?: number): void => {
    steps.push({ order: order++, phase, title, detail, durationMin, layerIndex });
  };

  push('准备', '场地放线与基底处理', '复核作品尺寸与朝向（主迎风面与主导风向关系），平整压实基底，设置排水坡度，准备模板、夯具、含水率快速测定与喷胶设备。', 120);
  push('拌料', '沙料配合与拌合', `录入参数：含水率 ${mat.moisturePct}%、粒径 ${mat.grainMm}mm、加胶比例 ${mat.gluePct}%、夯实度目标 ${(mat.compaction * 100).toFixed(0)}%。按配比加水/胶拌合均匀，做手捏成团、落地散开试验；沙料总量约 ${totalSandTons.toFixed(1)} 吨。`, 90);

  layers.forEach((ly) => {
    push(
      '分层堆筑',
      `第 ${ly.index + 1}/${layers.length} 层上料与分层夯实（厚 ${ly.heightM.toFixed(2)}m）`,
      `本层沙量约 ${ly.volumeM3.toFixed(2)}m³（${ly.sandTons.toFixed(2)}t，${ly.solidVox.toLocaleString()} 体素）；铺料厚度控制 12cm，含水率偏差 ≤±1%，分层夯实 ${ly.compactPasses} 遍至目标夯实度，层间刨毛 1~2cm 保证结合。`,
      35 + Math.round(ly.volumeM3 * 12),
      ly.index,
    );
  });

  push('支模', '模板与支撑支设', `按台账支设 ${formworks.filter((f) => f.kind === '分层侧模').length} 套分层侧模；对 ${report?.riskySegmentCount ?? 0} 处超限悬挑/跨空段支设拱架或悬挑支撑，薄壁区域加装夹具。模板内侧脱模剂/衬层处理，支撑落脚处垫板扩散荷载。`, 180);
  push('雕刻修形', '形体雕刻与细节修整', '按体素设计 / OBJ 模型放样控制线，自上而下雕刻外轮廓与细节；悬挑、拱券、薄壁部位先保留 1~2cm 修整余量，最后精修；过程中持续核对本系统稳定性标红区域。', 360);

  if (glueZones.length > 0 || glueSurfaceAreaM2 > 0) {
    push(
      '喷胶加固',
      `手动刷选区域喷胶（${glueZones.length} 个区块，约 ${glueSurfaceAreaM2.toFixed(1)} m²）`,
      `按编辑器中刷选的胶层区域分两遍喷涂：第一遍渗透、第二遍成膜；区块平均胶强 ${(glueZones[0]?.avgStrength ?? 0).toFixed(2)}。重点覆盖悬挑根部、薄壁两侧与迎风面。每遍间隔 ≥30min，固化 ≥24h 方可拆模与承受风荷载。`,
      150,
    );
  } else {
    push('喷胶加固', '关键部位喷胶加固', '虽未检测到刷胶区域，仍建议对超限悬挑、薄壁与迎风面按风险清单手动刷喷胶加固（编辑器中使用喷胶笔刷选后重新生成本工序）。', 90);
  }

  push('模板拆除', '按顺序拆除模板与支撑', `严格按拆除顺序清单执行：先拆顶层分层侧模（自上而下周转），再拆薄壁夹具，最后对称卸落拱架与悬挑支撑；作业前确认 24h 固化与天气窗口（风速 < 10m/s、无降雨）。`, 120);
  push('验收交底', '成品验收与两月值守', '对照施工交底书逐项验收尺寸、结构与胶层；交付后按风蚀推演的每周外形节点巡查拍照，大风/降雨过程后即时复查悬挑与薄壁；展期 60 天内每周记录外形变化。', 90);

  const totalEstimatedHours = Math.round((steps.reduce((a, s) => a + s.durationMin, 0) / 60) * 10) / 10;

  const notes = [
    `展期按 ${60} 天（约两个月）组织，推演与天气序列均为 60 天。`,
    '所有承重模板 / 支撑必须在喷胶固化 ≥24h 且天气窗口满足时拆除，严禁提前。',
    '每日关注天气预报：推演中 ≥12m/s 大风过程与暴雨日为高风险窗口，应提前覆盖或加固。',
    '本计划由体素模型与材料参数自动生成，开工前需由现场结构负责人复核签字。',
  ];

  return {
    liftVox: LIFT_VOX,
    liftHeightM: LIFT_HEIGHT_M,
    layers,
    steps,
    formworks,
    removalSequence,
    glueZones,
    glueSurfaceAreaM2,
    totalSandTons,
    totalEstimatedHours,
    notes,
  };
}

/** 供 report 使用的常量重导出（避免页面直接依赖魔数） */
export { CELLS };
