// 内置测试作品的程序化体素生成器（确定性，固定种子几何）。
// 三座作品：
//  1. 望海城堡（旗舰，grid 200×160×200 @0.05m = 640 万格，实沙 ≥200 万）：
//     大沙台 + 城墙/城垛 + 四角塔楼 + 中央主堡 + 悬挑观景台 + 拱门 + 台阶 + 薄壁沙鳍 + 预喷胶迎风区；
//  2. 跃浪海豚（有机造型，椭球组合 + 浪涌）；
//  3. 太阳金字塔（分层夯实阶梯金字塔，对应堆塑工序页面的典型对象）。
import type { GridDim, WorkRecord, SandMaterial } from './types';
import { Rng } from './rng';
import { voxelizeObjText } from './obj';

export const VOX = 0.05;

class Builder {
  vox: Uint8Array;
  glue: Uint8Array;
  constructor(public g: GridDim) {
    this.vox = new Uint8Array(g.nx * g.ny * g.nz);
    this.glue = new Uint8Array(g.nx * g.ny * g.nz);
  }

  private i(x: number, y: number, z: number): number {
    return x + this.g.nx * (z + this.g.nz * y);
  }

  set(x: number, y: number, z: number, v = 1): void {
    if (x < 0 || y < 0 || z < 0 || x >= this.g.nx || y >= this.g.ny || z >= this.g.nz) return;
    this.vox[this.i(x, y, z)] = v;
  }

  get(x: number, y: number, z: number): number {
    if (x < 0 || y < 0 || z < 0 || x >= this.g.nx || y >= this.g.ny || z >= this.g.nz) return 0;
    return this.vox[this.i(x, y, z)];
  }

  /** 实心盒（含端点） */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, v = 1): void {
    const xa = Math.max(0, Math.min(x0, x1)), xb = Math.min(this.g.nx - 1, Math.max(x0, x1));
    const ya = Math.max(0, Math.min(y0, y1)), yb = Math.min(this.g.ny - 1, Math.max(y0, y1));
    const za = Math.max(0, Math.min(z0, z1)), zb = Math.min(this.g.nz - 1, Math.max(z0, z1));
    for (let y = ya; y <= yb; y++) {
      const base = this.g.nx * (this.g.nz * y);
      for (let z = za; z <= zb; z++) {
        const row = base + this.g.nx * z;
        for (let x = xa; x <= xb; x++) this.vox[row + x] = v;
      }
    }
  }

  /** 圆角矩形台（竖直拉伸），corners 为圆角半径（体素） */
  roundedSlab(cx: number, cz: number, hx: number, hz: number, y0: number, y1: number, cr: number, v = 1): void {
    const x0 = Math.max(0, cx - hx), x1 = Math.min(this.g.nx - 1, cx + hx);
    const z0 = Math.max(0, cz - hz), z1 = Math.min(this.g.nz - 1, cz + hz);
    const cr2 = cr * cr;
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          // 到圆角矩形的有符号判定
          const qx = Math.max(Math.abs(x - cx) - (hx - cr), 0);
          const qz = Math.max(Math.abs(z - cz) - (hz - cr), 0);
          if (qx * qx + qz * qz <= cr2) this.vox[this.i(x, y, z)] = v;
        }
      }
    }
  }

  /** 竖直圆柱（实心） */
  cylinder(cx: number, cz: number, r: number, y0: number, y1: number, v = 1): void {
    const r2 = r * r;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(this.g.nx - 1, Math.ceil(cx + r));
    const z0 = Math.max(0, Math.floor(cz - r)), z1 = Math.min(this.g.nz - 1, Math.ceil(cz + r));
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        const dz = z - cz;
        for (let x = x0; x <= x1; x++) {
          const dx = x - cx;
          if (dx * dx + dz * dz <= r2) this.vox[this.i(x, y, z)] = v;
        }
      }
    }
  }

  /** 椭球（实心） */
  ellipsoid(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, v = 1): void {
    const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(this.g.nx - 1, Math.ceil(cx + rx));
    const y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(this.g.ny - 1, Math.ceil(cy + ry));
    const z0 = Math.max(0, Math.floor(cz - rz)), z1 = Math.min(this.g.nz - 1, Math.ceil(cz + rz));
    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) / ry;
      for (let z = z0; z <= z1; z++) {
        const dz = (z - cz) / rz;
        for (let x = x0; x <= x1; x++) {
          const dx = (x - cx) / rx;
          if (dx * dx + dy * dy + dz * dz <= 1) this.vox[this.i(x, y, z)] = v;
        }
      }
    }
  }

  /** 圆台/锥台（竖直，半径随 y 线性变化） */
  frustum(cx: number, cz: number, rBottom: number, rTop: number, y0: number, y1: number, v = 1): void {
    const h = Math.max(1, y1 - y0);
    for (let y = y0; y <= y1; y++) {
      const t = (y - y0) / h;
      const r = rBottom + (rTop - rBottom) * t;
      this.cylinder(cx, cz, r, y, y, v);
    }
  }

  /** 沿 z 方向的台阶：x 宽 wx，z 从 z0 到 z1，高度随 z 线性升到 yTop */
  stairsZ(cx: number, xHalf: number, z0: number, z1: number, yTop: number, v = 1): void {
    const len = Math.max(1, z1 - z0);
    for (let z = z0; z <= z1; z++) {
      const t = (z - z0) / len;
      const h = Math.max(1, Math.round(1 + t * yTop));
      this.box(cx - xHalf, 0, z, cx + xHalf, h, z, v);
    }
  }

  /** 城垛：沿一段墙均匀布置垛口 */
  merlonsX(x0: number, x1: number, z: number, yBase: number, h: number, thickZ: number, step = 10, w = 6): void {
    for (let x = x0; x <= x1; x += step) {
      this.box(x, yBase, z - Math.floor(thickZ / 2), x + w - 1, yBase + h - 1, z + Math.floor(thickZ / 2) - 1, 1);
    }
  }
  merlonsZ(z0: number, z1: number, x: number, yBase: number, h: number, thickX: number, step = 10, w = 6): void {
    for (let z = z0; z <= z1; z += step) {
      this.box(x - Math.floor(thickX / 2), yBase, z, x + Math.floor(thickX / 2) - 1, yBase + h - 1, z + w - 1, 1);
    }
  }

  /** 刷胶（盒状区域，带强度） */
  glueBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, strength = 210): void {
    const xa = Math.max(0, x0), xb = Math.min(this.g.nx - 1, x1);
    const ya = Math.max(0, y0), yb = Math.min(this.g.ny - 1, y1);
    const za = Math.max(0, z0), zb = Math.min(this.g.nz - 1, z1);
    for (let y = ya; y <= yb; y++) for (let z = za; z <= zb; z++) {
      const base = this.g.nx * (this.g.nz * y) + this.g.nx * z;
      for (let x = xa; x <= xb; x++) {
        const i = base + x;
        if (this.vox[i] && this.glue[i] < strength) this.glue[i] = strength;
      }
    }
  }

  glueCylinder(cx: number, cz: number, r: number, y0: number, y1: number, strength = 220): void {
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) for (let z = Math.floor(cz - r); z <= Math.ceil(cz + r); z++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if (x < 0 || z < 0 || x >= this.g.nx || z >= this.g.nz) continue;
        const dx = x - cx, dz = z - cz;
        if (dx * dx + dz * dz > r2) continue;
        const i = this.i(x, y, z);
        if (this.vox[i] && this.glue[i] < strength) this.glue[i] = strength;
      }
    }
  }

  occupiedCount(): number {
    let n = 0;
    for (let i = 0; i < this.vox.length; i++) if (this.vox[i]) n++;
    return n;
  }
}

const FIXED_TS = Date.UTC(2026, 6, 12, 9, 0, 0);

function baseWork(id: string, name: string, desc: string, g: GridDim, material: SandMaterial, genSeed: number): WorkRecord {
  return {
    id, name, description: desc,
    createdAt: FIXED_TS, updatedAt: FIXED_TS,
    grid: g, material,
    builtin: true, genSeed,
    vox: new Uint8Array(g.nx * g.ny * g.nz),
    glue: new Uint8Array(g.nx * g.ny * g.nz),
  };
}

/** 作品一：望海城堡（旗舰） */
export function buildCastle(): WorkRecord {
  const g: GridDim = { nx: 200, ny: 160, nz: 200, vs: VOX };
  const work = baseWork(
    'builtin-castle', '望海城堡',
    '海滨沙雕节旗舰作品：圆角大沙台、四门城墙、四角塔楼、中央主堡与悬挑观景台；含拱门、台阶、薄壁沙鳍与迎风面预喷胶区。材料偏干、加胶低，用于考验大风过程下的风蚀与坍塌。',
    g,
    { moisture: 6.5, particleSize: 0.28, glueRatio: 1.5, density: 1.6 },
    4652201,
  );
  const b = new Builder(g);
  const C = 100; // 中心

  // 1) 圆角大沙台（约 9.4m 级底座，台顶 y=22 与城墙/城门基底对齐）
  b.roundedSlab(C, C, 94, 94, 0, 22, 20);
  // 沙台边缘轻微起伏（用几个椭球堆出沙脊）
  const rng = new Rng(4652201);
  for (let k = 0; k < 26; k++) {
    const ang = rng.range(0, Math.PI * 2);
    const rad = rng.range(78, 92);
    const x = C + Math.cos(ang) * rad;
    const z = C + Math.sin(ang) * rad;
    b.ellipsoid(x, rng.range(20, 26), z, rng.range(6, 12), rng.range(3, 6), rng.range(6, 12));
  }

  // 2) 城墙围合（外框 112×112，墙厚 10，高 56，坐于沙台 y=22 之上）
  const W0 = 44, W1 = 156, T = 10, Y0 = 22, Y1 = 78;
  b.box(W0, Y0, W0, W1, Y1, W0 + T - 1);          // 北墙 z=44..53
  b.box(W0, Y0, W1 - T + 1, W1, Y1, W1);          // 南墙 z=147..156
  b.box(W0, Y0, W0 + T, W0 + T - 1, Y1, W0 + T - 1 + (W1 - W0 - 2 * T)); // 西墙
  b.box(W1 - T + 1, Y0, W0 + T, W1, Y1, W1 - T);  // 东墙
  // 城垛
  b.merlonsX(W0, W1, W0 + 2, Y1 + 1, 7, T);
  b.merlonsX(W0, W1, W1 - 2, Y1 + 1, 7, T);
  b.merlonsZ(W0 + T, W1 - T, W0 + 2, Y1 + 1, 7, T);
  b.merlonsZ(W0 + T, W1 - T, W1 - 2, Y1 + 1, 7, T);

  // 3) 南门拱门：先挖矩形门洞穿透南墙，再挖半圆拱顶
  b.box(92, Y0, W1 - T + 1, 108, Y0 + 18, W1, 0);
  for (let y = Y0 + 19; y <= Y0 + 27; y++) {
    const t = (y - (Y0 + 19)) / 8;
    const half = Math.round(9 * Math.sqrt(Math.max(0, 1 - t * t)));
    b.box(C - half, y, W1 - T + 1, C + half, y, W1, 0);
  }
  // 门前台阶（自沙台南缘拾级而上到城门）
  b.stairsZ(C, 11, W1 + 1, 190, 22);

  // 4) 四角塔楼（圆柱 r=18，y=22..122，顶部加厚环 + 垛口）
  const towers: Array<[number, number]> = [[W0 + 6, W0 + 6], [W1 - 6, W0 + 6], [W0 + 6, W1 - 6], [W1 - 6, W1 - 6]];
  for (const [tx, tz] of towers) {
    b.cylinder(tx, tz, 18, Y0, 120);
    b.cylinder(tx, tz, 20, 120, 126); // 顶部挑檐环（轻微悬挑）
    b.cylinder(tx, tz, 17, 126, 130);
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      const mx = Math.round(tx + Math.cos(ang) * 16);
      const mz = Math.round(tz + Math.sin(ang) * 16);
      b.box(mx - 2, 130, mz - 2, mx + 3, 137, mz + 3);
    }
    // 塔身分节箍（水平环带，增加层次）
    b.cylinder(tx, tz, 18.6, 52, 55);
    b.cylinder(tx, tz, 18.6, 84, 87);
  }

  // 5) 中央主堡（大实块 + 上层）
  b.roundedSlab(C, C, 36, 36, Y0, 130, 7);    // 主堡 72×72，高 108（旗舰体量主体）
  b.roundedSlab(C, C, 20, 20, 130, 150, 5);  // 上层 40×40，坐于主堡顶部
  b.merlonsX(C - 20, C + 20, C - 18, 150, 6, 8, 8, 5);
  b.merlonsX(C - 20, C + 20, C + 18, 150, 6, 8, 8, 5);
  b.merlonsZ(C - 18, C + 18, C - 18, 150, 6, 8, 8, 5);
  b.merlonsZ(C - 18, C + 18, C + 18, 150, 6, 8, 8, 5);

  // 6) 悬挑观景台（主堡东脸 +x 外挑 16 体素 ≈ 0.8m，位于配殿顶 y=76 以上、
  //    东城墙 y≤78 与塔楼之外）—— 稳定性必标红、风暴中优先坍塌
  b.box(C + 36, 88, C - 14, C + 52, 92, C + 14);   // 台板 x136..152 / y88..92 / z86..114
  // 前沿矮栏
  b.box(C + 51, 92, C - 14, C + 52, 96, C + 14);
  // 两个短斜撑（仅贴墙面，托不住外端）
  b.box(C + 36, 80, C - 10, C + 38, 88, C - 8);
  b.box(C + 36, 80, C + 8, C + 38, 88, C + 10);

  // 7) 薄壁沙鳍（主堡顶部装饰墙，厚 3 体素 = 0.15m）—— 薄壁必标红
  b.box(C - 1, 150, C - 12, C + 1, 164, C + 12);

  // 8) 院内两侧配殿（实心块）
  b.box(58, Y0, 70, 74, 70, 108);
  b.box(126, Y0, 70, 142, 70, 108);
  b.box(58, 70, 70, 74, 76, 108);
  b.box(126, 70, 70, 142, 76, 108);

  // 9) 迎风面（东南）预喷胶区：南墙东段 + 东墙南段 + 东南塔楼冠部
  b.glueBox(108, 24, W1 - T + 1, W1, 76, W1, 205);
  b.glueBox(W1 - T + 1, 24, 108, W1, 76, W1, 205);
  b.glueCylinder(W1 - 6, W1 - 6, 21, 120, 137, 225);
  b.glueBox(C + 36, 88, C - 14, C + 52, 96, C + 14, 150); // 新悬挑观景台刷胶

  work.vox = b.vox;
  work.glue = b.glue;
  return work;
}

/** 作品二：跃浪海豚（有机造型） */
export function buildDolphin(): WorkRecord {
  const g: GridDim = { nx: 168, ny: 112, nz: 168, vs: 0.055 };
  const work = baseWork(
    'builtin-dolphin', '跃浪海豚',
    '有机造型测试作品：弧形浪涌底座上的跃出海豚，含身体、吻部、背鳍、胸鳍与尾鳍；材料湿润、加胶适中，用于观察曲面风蚀与雨后质感。',
    g,
    { moisture: 11, particleSize: 0.18, glueRatio: 2.5, density: 1.65 },
    4652202,
  );
  const b = new Builder(g);
  const C = 84;

  // 浪涌底座：多层椭球堆叠成浪
  b.roundedSlab(C, C, 74, 60, 0, 8, 26);
  const waves: Array<[number, number, number, number, number, number]> = [
    [C - 30, 14, C + 10, 34, 12, 26],
    [C + 26, 16, C - 14, 30, 14, 22],
    [C + 6, 12, C + 34, 26, 10, 20],
    [C - 8, 18, C - 30, 24, 12, 18],
  ];
  for (const [x, y, z, rx, ry, rz] of waves) b.ellipsoid(x, y, z, rx, ry, rz);
  // 浪头卷曲（ torus 近似：环）
  const curl = (cx: number, cy: number, cz: number, R: number, r: number) => {
    for (let a = 0; a < Math.PI * 2; a += 0.08) {
      const px = cx + Math.cos(a) * R;
      const py = cy + Math.sin(a) * R * 0.8;
      b.ellipsoid(px, py, cz, r, r, r * 1.4);
    }
  };
  curl(C - 44, 26, C + 20, 16, 6);
  curl(C + 40, 28, C - 24, 14, 5);

  // 海豚身体（斜向跃出：沿 x 轴倾斜的椭球串）
  const bodyY = 58;
  b.ellipsoid(C, bodyY, C, 34, 15, 13);                 // 躯干
  b.ellipsoid(C + 26, bodyY + 8, C, 16, 11, 10);        // 头部
  b.ellipsoid(C + 40, bodyY + 12, C, 12, 5, 6);          // 吻部
  b.ellipsoid(C - 30, bodyY - 2, C, 14, 8, 9);           // 尾柄
  // 背鳍（薄片椭球）
  b.ellipsoid(C - 4, bodyY + 15, C, 6, 14, 3);
  // 胸鳍
  b.ellipsoid(C + 14, bodyY - 8, C + 12, 5, 4, 12);
  b.ellipsoid(C + 14, bodyY - 8, C - 12, 5, 4, 12);
  // 尾鳍（两片水平叶）
  b.ellipsoid(C - 44, bodyY - 4, C + 10, 12, 3.5, 9);
  b.ellipsoid(C - 44, bodyY - 4, C - 10, 12, 3.5, 9);
  // 眼睛位置不挖空（保持体素完整）；少量喷胶在背部迎风面
  b.glueBox(C - 20, bodyY + 10, C - 12, C + 20, bodyY + 22, C + 12, 160);

  work.vox = b.vox;
  work.glue = b.glue;
  return work;
}

/** 作品三：太阳金字塔（分层夯实典型） */
export function buildPyramid(): WorkRecord {
  const g: GridDim = { nx: 184, ny: 128, nz: 184, vs: 0.05 };
  const work = baseWork(
    'builtin-pyramid', '太阳金字塔',
    '七层阶梯金字塔 + 顶部神庙与中央台阶，是分层夯实与模板拆除工序的典型对象；材料含水率高、加胶充足，作为抗风蚀对照作品。',
    g,
    { moisture: 11, particleSize: 0.34, glueRatio: 4, density: 1.62 },
    4652203,
  );
  const b = new Builder(g);
  const C = 92;
  const tiers = 7;
  const tierH = 11;
  const inset = 11;
  let half = 82;
  for (let t = 0; t < tiers; t++) {
    const y0 = t * tierH;
    const y1 = y0 + tierH - 1;
    b.roundedSlab(C, C, half, half, y0, y1, 6);
    // 每层外缘的夯层线（略深色由材质色带处理，这里加一圈稍凸的压边）
    b.box(C - half, y1, C - half, C + half, y1 + 1, C - half + 2);
    b.box(C - half, y1, C + half - 2, C + half, y1 + 1, C + half);
    b.box(C - half, y1, C - half, C - half + 2, y1 + 1, C + half);
    b.box(C + half - 2, y1, C - half, C + half, y1 + 1, C + half);
    half -= inset;
  }
  const topY = tiers * tierH; // 77
  // 顶部神庙
  b.box(C - 16, topY, C - 16, C + 16, topY + 22, C + 16);
  b.box(C - 20, topY + 22, C - 20, C + 20, topY + 26, C + 20); // 屋顶挑檐（小悬挑）
  b.merlonsX(C - 20, C + 20, C - 18, topY + 27, 5, 6, 9, 5);
  b.merlonsX(C - 20, C + 20, C + 18, topY + 27, 5, 6, 9, 5);
  // 中央大台阶（南向，贯通七层）
  for (let t = 0; t < tiers; t++) {
    const y0 = t * tierH;
    const zOuter = C + 82 - t * inset;
    b.box(C - 8, y0, zOuter - 12, C + 8, y0 + tierH - 1, zOuter + 2);
  }
  b.stairsZ(C, 9, C + 84, C + 92, 8);
  // 神庙门
  b.box(C - 4, topY, C + 15, C + 4, topY + 12, C + 16, 0);
  // 顶部方尖碑（薄壁高片）
  b.box(C - 2, topY + 26, C - 2, C + 2, topY + 44, C + 2);
  // 喷胶：神庙与台阶
  b.glueBox(C - 20, topY, C - 20, C + 20, topY + 32, C + 20, 230);
  b.glueBox(C - 8, 0, C + 70, C + 8, topY, C + 92, 180);

  work.vox = b.vox;
  work.glue = b.glue;
  return work;
}

/** 全部内置作品（顺序即作品库展示顺序） */
export function buildTestWorks(): WorkRecord[] {
  return [buildCastle(), buildPyramid(), buildDolphin()];
}

/** 新建空白作品的默认网格（标准 307 万格；大型 640 万格，均满足 ≥200 万体素规模） */
export function blankWork(id: string, name: string, preset: 'standard' | 'large' = 'standard'): WorkRecord {
  const g: GridDim = preset === 'large'
    ? { nx: 200, ny: 160, nz: 200, vs: 0.05 }
    : { nx: 160, ny: 120, nz: 160, vs: 0.05 };
  const w = baseWork(id, name, '用户新建作品：在编辑器中体素雕刻或导入 OBJ。', g,
    { moisture: 9, particleSize: 0.22, glueRatio: 2, density: 1.6 }, Date.now() % 100000);
  // 给一个薄薄的初始沙底，方便开始雕刻
  const b = new Builder(g);
  b.roundedSlab(Math.floor(g.nx / 2), Math.floor(g.nz / 2), Math.floor(g.nx * 0.38), Math.floor(g.nz * 0.38), 0, 3, 10);
  w.vox = b.vox;
  w.glue = b.glue;
  w.createdAt = Date.now();
  w.updatedAt = w.createdAt;
  return w;
}

/** 由 OBJ 文本创建新作品（自动体素化 + 实体填充） */
export function workFromObjText(id: string, name: string, objText: string): WorkRecord {
  const g: GridDim = { nx: 168, ny: 168, nz: 168, vs: 0.05 };
  const w = baseWork(id, name, `由 OBJ 导入并体素化（${g.nx}³ 网格）。`, g,
    { moisture: 9, particleSize: 0.22, glueRatio: 2, density: 1.6 }, Date.now() % 100000);
  w.vox = voxelizeObjText(objText, g);
  w.createdAt = Date.now();
  w.updatedAt = w.createdAt;
  return w;
}
