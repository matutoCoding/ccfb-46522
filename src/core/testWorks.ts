/**
 * 自造测试作品（首次启动写入 IndexedDB 的内置作品）。
 *
 * 三套作品覆盖不同结构特征与天气压力场景：
 *  1. builtin-castle 滨海城堡：高墙 + 拱门洞 + 两座角楼 + 一道超限悬挑观景台
 *     （未刷胶，编辑器中应被标红，storm-pass 推演下会经历风蚀与坍塌）；
 *  2. builtin-wave  涌浪：前倾浪体 + 卷曲浪尖（悬挑/跨空）+ 细浪脊（薄壁），
 *     部分浪尖预置喷胶，配 extreme-typhoon 压力序列；
 *  3. builtin-lighthouse 海岸灯塔：收分塔 + 安全尺度观景挑台 + 细栏杆，
 *     作为稳定基准，配 coastal-breeze。
 *
 * 全部在 128³ = 2,097,152 体素网格内程序化生成，确定性、无随机。
 */
import { VoxelField } from './VoxelField';
import { vid, GRID_N as N } from './grid';
import { MATERIAL_PRESETS } from './material';
import type { SandMaterial } from './types';

export interface BuiltinWorkSeed {
  id: string;
  name: string;
  description: string;
  material: SandMaterial;
  weatherPresetId: string;
  weatherSeed: number;
  field: VoxelField;
}

/** 直接操作数组的体素建造器（生成结束后统一标记全脏） */
class Builder {
  f = new VoxelField();

  solid(x: number, y: number, z: number, v: boolean = true): void {
    if (x < 0 || y < 0 || z < 0 || x >= N || y >= N || z >= N) return;
    this.f.occ[vid(x, y, z)] = v ? 1 : 0;
  }

  glueAt(x: number, y: number, z: number, v: number): void {
    if (x < 0 || y < 0 || z < 0 || x >= N || y >= N || z >= N) return;
    this.f.glue[vid(x, y, z)] = Math.max(this.f.glue[vid(x, y, z)], v);
  }

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    for (let y = y0; y <= y1; y++)
      for (let z = z0; z <= z1; z++)
        for (let x = x0; x <= x1; x++) this.solid(x, y, z);
  }

  carveBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    for (let y = y0; y <= y1; y++)
      for (let z = z0; z <= z1; z++)
        for (let x = x0; x <= x1; x++) this.solid(x, y, z, false);
  }

  /** 超椭圆柱（p=2 圆柱，p=4 圆角方柱），半径可随 y 线性收分 */
  column(
    cx: number, cz: number, y0: number, y1: number,
    rx0: number, rz0: number, rx1?: number, rz1?: number, power: number = 2,
  ): void {
    const ax1 = rx1 ?? rx0, az1 = rz1 ?? rz0;
    const p = power;
    for (let y = y0; y <= y1; y++) {
      const t = (y - y0) / Math.max(1, y1 - y0);
      const rx = rx0 + (ax1 - rx0) * t;
      const rz = rz0 + (az1 - rz0) * t;
      for (let z = Math.floor(cz - rz) - 1; z <= Math.ceil(cz + rz) + 1; z++) {
        for (let x = Math.floor(cx - rx) - 1; x <= Math.ceil(cx + rx) + 1; x++) {
          const dx = Math.abs(x - cx) / rx;
          const dz = Math.abs(z - cz) / rz;
          if (Math.pow(dx, p) + Math.pow(dz, p) <= 1) this.solid(x, y, z);
        }
      }
    }
  }

  /** 挖掉超椭圆柱内部（用于形成环墙 / 拱腔） */
  carveColumn(
    cx: number, cz: number, y0: number, y1: number,
    rx: number, rz: number, power: number = 2,
  ): void {
    const p = power;
    for (let y = y0; y <= y1; y++) {
      for (let z = Math.floor(cz - rz) - 1; z <= Math.ceil(cz + rz) + 1; z++) {
        for (let x = Math.floor(cx - rx) - 1; x <= Math.ceil(cx + rx) + 1; x++) {
          const dx = Math.abs(x - cx) / rx;
          const dz = Math.abs(z - cz) / rz;
          if (Math.pow(dx, p) + Math.pow(dz, p) <= 1) this.solid(x, y, z, false);
        }
      }
    }
  }

  ellipsoid(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): void {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
      for (let z = Math.floor(cz - rz); z <= Math.ceil(cz + rz); z++)
        for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
          const d =
            Math.pow((x - cx) / rx, 2) +
            Math.pow((y - cy) / ry, 2) +
            Math.pow((z - cz) / rz, 2);
          if (d <= 1) this.solid(x, y, z);
        }
  }

  /** 球内刷胶（取 max 强度） */
  glueSphere(cx: number, cy: number, cz: number, r: number, strength: number): void {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++)
      for (let z = Math.floor(cz - r); z <= Math.ceil(cz + r); z++)
        for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
          if (Math.pow(x - cx, 2) + Math.pow(y - cy, 2) + Math.pow(z - cz, 2) <= r * r) {
            this.glueAt(x, y, z, strength);
          }
        }
  }

  finish(): VoxelField {
    this.f.markAllDirty();
    return this.f;
  }
}

/** 拱形门洞判定：x 中心 cx，半宽 r，直墙到 springY，拱顶 springY+r */
function inArchOpening(x: number, y: number, cx: number, r: number, springY: number): boolean {
  const dx = x - cx;
  if (Math.abs(dx) > r) return false;
  if (y >= 12 && y <= springY) return true;
  if (y > springY && y <= springY + r) {
    return (dx * dx + (y - springY) * (y - springY)) <= r * r;
  }
  return false;
}

function buildCastle(): BuiltinWorkSeed {
  const b = new Builder();
  const mat = MATERIAL_PRESETS.castle;

  // 基座与平台
  b.box(22, 0, 28, 106, 6, 100);
  b.box(26, 6, 32, 102, 12, 96);

  // 主堡圆角方塔（收分）
  b.column(64, 58, 12, 72, 21, 19, 17, 15, 4);

  // 塔顶薄 parapet 环（外环 19/17、内环 16/14 -> 环厚约 3 体素 ≈ 0.18m，触发薄壁提示）
  b.column(64, 58, 72, 74, 19, 17, 19, 17, 4);
  b.carveColumn(64, 58, 72, 74, 16, 14, 4);

  // 雉堞（沿超椭圆周长布块）
  for (let i = 0; i < 26; i++) {
    const th = (i / 26) * Math.PI * 2;
    const p = 4;
    const cx = 64 + 18 * Math.sign(Math.cos(th)) * Math.pow(Math.abs(Math.cos(th)), 2 / p);
    const cz = 58 + 16 * Math.sign(Math.sin(th)) * Math.pow(Math.abs(Math.sin(th)), 2 / p);
    b.box(Math.round(cx) - 2, 75, Math.round(cz) - 2, Math.round(cx) + 2, 80, Math.round(cz) + 2);
  }

  // 前门墙（朝 +z）
  b.box(34, 12, 84, 94, 42, 96);
  // 拱门雕刻（贯通墙厚）
  for (let y = 12; y <= 31; y++)
    for (let z = 82; z <= 98; z++)
      for (let x = 54; x <= 74; x++) {
        if (inArchOpening(x, y, 64, 8, 22)) b.solid(x, y, z, false);
      }

  // 门拱圈预置喷胶（拱周 2 体素带）
  for (let y = 12; y <= 32; y++)
    for (let z = 88; z <= 97; z++)
      for (let x = 52; x <= 76; x++) {
        if (b.f.occ[vid(x, y, z)] !== 1) continue;
        let near = false;
        for (let dy = -2; dy <= 2 && !near; dy++)
          for (let dx = -2; dx <= 2 && !near; dx++)
            for (let dz = -2; dz <= 2 && !near; dz++) {
              const nx = x + dx, ny = y + dy, nz = z + dz;
              if (nx < 0 || ny < 0 || nz < 0 || nx >= N || ny >= N || nz >= N) continue;
              if (b.f.occ[vid(nx, ny, nz)] === 0 && inArchOpening(nx, ny, 64, 8, 22)) near = true;
            }
        if (near) b.glueAt(x, y, z, 215);
      }

  // 两座角楼 + 穹顶
  for (const tx of [40, 88]) {
    b.column(tx, 90, 12, 48, 10, 10, 9, 9, 3);
    b.ellipsoid(tx, 48, 90, 10, 8, 10);
    // 角楼小窗（雕刻凹洞）
    b.carveBox(tx - 2, 30, 98, tx + 2, 36, 100);
  }

  // 主堡前方超限悬挑观景台（核心风险件：挑出约 16 体素 ≈ 0.96m，未刷胶）
  b.box(50, 44, 74, 78, 47, 92);
  // 外缘女儿墙
  b.box(50, 47, 88, 78, 51, 92);
  // 台面细节：两个矮墩
  b.box(54, 47, 80, 58, 50, 84);
  b.box(70, 47, 80, 74, 50, 84);

  return {
    id: 'builtin-castle',
    name: '滨海城堡 · 一号作品',
    description: '带拱门洞、双角楼与悬挑观景台的城堡造型；观景台未做喷胶加固，用于演示悬挑标红与大风过程坍塌推演。',
    material: mat,
    weatherPresetId: 'storm-pass',
    weatherSeed: 20260601,
    field: b.finish(),
  };
}

function buildWave(): BuiltinWorkSeed {
  const b = new Builder();
  const mat = MATERIAL_PRESETS.wave;

  // 浪基沙丘
  b.ellipsoid(64, 9, 62, 50, 11, 36);

  // 前倾浪体（随高度向 +z 前倾、收窄、减厚）
  for (let y = 14; y <= 72; y++) {
    const t = (y - 14) / 58;
    const zc = 58 + 30 * Math.pow(t, 2.0);
    const hz = 9 - 4 * t;
    const hx = 40 - 12 * t;
    for (let z = Math.floor(zc - hz) - 1; z <= Math.ceil(zc + hz) + 1; z++)
      for (let x = Math.floor(64 - hx) - 1; x <= Math.ceil(64 + hx) + 1; x++) {
        if (Math.abs(z - zc) <= hz && Math.abs(x - 64) <= hx) b.solid(x, y, z);
      }
  }

  // 卷曲浪尖：z-y 平面圆弧管（沿 x 挤出），弧端与浪体相接
  const Cz = 82, Cy = 66, R = 13, tube = 3.6;
  const th0 = -1.75, th1 = 2.27; // -100° .. 130°
  for (let y = 50; y <= 82; y++)
    for (let z = 70; z <= 100; z++)
      for (let x = 36; x <= 92; x++) {
        if (Math.abs(x - 64) > 26) continue;
        const dz = z - Cz, dy = y - Cy;
        const rho = Math.sqrt(dz * dz + dy * dy);
        const th = Math.atan2(dy, dz); // [-π, π]，弧区间 [-100°, 130°] 连续
        if (th < th0 || th > th1) continue;
        if (Math.abs(rho - R) <= tube) b.solid(x, y, z);
      }

  // 细浪脊（约 3 体素厚 -> 薄壁提示）
  for (let y = 60; y <= 80; y++)
    for (let z = 78; z <= 98; z++)
      for (let x = 40; x <= 88; x++) {
        if (Math.abs(x - 64) > 24) continue;
        const dz = z - Cz, dy = y - Cy;
        const rho = Math.sqrt(dz * dz + dy * dy);
        const th = Math.atan2(dy, dz);
        if (th < 0.5 || th > 1.9) continue;
        if (Math.abs(rho - R) <= 1.9) b.solid(x, y, z);
      }

  // 浪尖内侧预置喷胶带（部分加固，对比未刷区域）
  for (let y = 58; y <= 76; y++)
    for (let z = 80; z <= 98; z++)
      for (let x = 40; x <= 88; x++) {
        const dz = z - Cz, dy = y - Cy;
        const rho = Math.sqrt(dz * dz + dy * dy);
        const th = Math.atan2(dy, dz);
        if (th >= 0.15 && th <= 1.25 && Math.abs(rho - R) <= tube) {
          b.glueAt(x, y, z, 175);
        }
      }

  return {
    id: 'builtin-wave',
    name: '涌浪 · 二号作品',
    description: '卷曲浪尖与细浪脊造型，含悬挑卷边与薄壁脊线；浪尖局部预置喷胶，配台风边缘压力天气序列。',
    material: mat,
    weatherPresetId: 'extreme-typhoon',
    weatherSeed: 20260701,
    field: b.finish(),
  };
}

function buildLighthouse(): BuiltinWorkSeed {
  const b = new Builder();
  const mat = MATERIAL_PRESETS.lighthouse;

  // 基座
  b.box(44, 0, 40, 84, 8, 80);
  // 收分灯塔身
  b.column(64, 60, 8, 84, 15, 15, 8.5, 8.5, 2);
  // 正门拱洞
  for (let y = 8; y <= 21; y++)
    for (let z = 70; z <= 80; z++)
      for (let x = 60; x <= 68; x++) {
        if (inArchOpening(x, y, 64, 4, 16)) b.solid(x, y, z, false);
      }
  // 观景挑台（挑出约 5 体素，在允许范围内 -> 稳定基准）
  b.column(64, 60, 70, 73, 15, 15, 15, 15, 2);
  // 栏杆立柱（3 体素细柱 -> 薄壁提示，属正常细部）
  for (let i = 0; i < 14; i++) {
    const th = (i / 14) * Math.PI * 2;
    const px = Math.round(64 + 13.5 * Math.cos(th));
    const pz = Math.round(60 + 13.5 * Math.sin(th));
    b.box(px - 1, 73, pz - 1, px + 1, 77, pz + 1);
  }
  // 灯室与穹顶
  b.column(64, 60, 84, 94, 7, 7, 7, 7, 2);
  b.ellipsoid(64, 94, 60, 8, 6, 8);
  // 灯室窗洞
  for (const th of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const wx = Math.round(64 + 7 * Math.cos(th));
    const wz = Math.round(60 + 7 * Math.sin(th));
    b.carveBox(wx - 1, 87, wz - 1, wx + 1, 91, wz + 1);
  }

  return {
    id: 'builtin-lighthouse',
    name: '海岸灯塔 · 三号作品',
    description: '收分塔身受风面积小、挑台尺度保守，作为稳定基准作品；栏杆细柱会被薄壁检测提示。',
    material: mat,
    weatherPresetId: 'coastal-breeze',
    weatherSeed: 20260501,
    field: b.finish(),
  };
}

/** 生成全部内置测试作品（每次调用重建，用于首次播种 / bench） */
export function createBuiltinWorks(): BuiltinWorkSeed[] {
  return [buildCastle(), buildWave(), buildLighthouse()];
}

/** 空白作品的默认材料 */
export function blankMaterial(): SandMaterial {
  return { ...MATERIAL_PRESETS.castle, gluePct: 0.5, sandColor: '#dcc08a' };
}
