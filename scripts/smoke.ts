/**
 * 核心算法冒烟 + 性能/复现验证（Node 运行，经 esbuild 打包）：
 *  npm run smoke
 *  - 三座内置作品网格/实沙规模（旗舰实沙 ≥ 200 万）
 *  - 60 天风蚀推演在 60s 内完成，周帧齐全
 *  - 同种子两次运行终态与周帧哈希完全一致（可复现）
 *  - 稳定性分析产出悬挑/薄壁指标与风险项
 *  - 工序计划与拆模顺序生成
 *  - OBJ 体素化
 */
import { buildTestWorks } from '../src/core/works';
import { builtinWeatherSequences } from '../src/core/weather';
import { runErosion } from '../src/core/erosion';
import { analyzeStability } from '../src/core/stability';
import { buildProcessPlan } from '../src/core/process';
import { voxelizeObjText } from '../src/core/obj';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const assert = (cond: boolean, msg: string) => {
  if (!cond) { console.error('❌ ASSERT FAILED:', msg); process.exitCode = 1; }
  else console.log('✅', msg);
};

const tStart = Date.now();
const works = buildTestWorks();
console.log('\n=== 内置作品 ===');
for (const w of works) {
  let occ = 0, glue = 0;
  for (let i = 0; i < w.vox.length; i++) { if (w.vox[i]) occ++; if (w.glue[i] > 40) glue++; }
  const cells = w.grid.nx * w.grid.ny * w.grid.nz;
  console.log(`- ${w.name}: grid ${w.grid.nx}x${w.grid.ny}x${w.grid.nz} = ${cells.toLocaleString()} cells @${w.grid.vs}m; occupied ${occ.toLocaleString()}; glue>40 ${glue.toLocaleString()}`);
  assert(cells >= 2_000_000, `${w.name} 网格规模 ≥ 200 万 (${cells})`);
}
const castle = works[0];
let castleOcc = 0;
for (const v of castle.vox) if (v) castleOcc++;
assert(castleOcc >= 2_000_000, `旗舰「望海城堡」实沙体素 ≥ 200 万 (${castleOcc.toLocaleString()})`);

console.log('\n=== 稳定性分析（城堡，当前造型）===');
const tAna0 = Date.now();
const ana = analyzeStability(castle.vox, castle.grid, { material: castle.material, glue: castle.glue });
console.log(`分析耗时 ${Date.now() - tAna0}ms；评分 ${ana.score} level=${ana.level}`);
console.log(`最大悬挑 ${ana.maxOverhangM}m (${ana.maxOverhangVox} vox) tip=${JSON.stringify(ana.overhangTip)}；限值 ${ana.overhangLimitM}m`);
console.log(`最薄壁厚 ${ana.thinMinM}m；悬挑体素 ${ana.overhangCount}；薄壁脊点 ${ana.thinCount}`);
console.log('Top 风险:');
for (const it of ana.items.slice(0, 8)) {
  console.log(`  [${it.kind}/${it.severity}] ${it.valueM}m vs limit ${it.limitM}m @ ${it.world.map((x) => x.toFixed(2)).join(',')}`);
}
assert(ana.maxOverhangM >= 0.7, `城堡刻意东脸悬挑被检出（最大悬挑 ${ana.maxOverhangM}m ≥ 0.7m）`);
assert(ana.thinMinM > 0 && ana.thinMinM <= 0.22, `薄壁沙鳍被检出（最薄 ${ana.thinMinM}m ≤ 0.22m）`);
assert(ana.overhangCount > 0, `悬挑超限体素被标红（${ana.overhangCount} 个）`);
assert(ana.items.length > 0, '风险清单非空');

console.log('\n=== 工序计划 ===');
const plan = buildProcessPlan(castle);
console.log(`层数 ${plan.layers.length}，模板段 ${plan.panels.length}，拆除工位 ${plan.removal.length}，总工时 ${plan.totalHours}`);
console.log('前 5 个拆除顺序:', plan.removal.slice(0, 5).map((r) => `${r.seq}:${r.panelId}`).join(' '));
console.log('最后 3 个拆除顺序:', plan.removal.slice(-3).map((r) => `${r.seq}:${r.panelId}`).join(' '));
assert(plan.layers.length >= 20, `分层数 ≥ 20（${plan.layers.length}）`);
assert(plan.removal.length === plan.panels.length && plan.removal.length > 100, `拆除顺序覆盖全部模板段（${plan.removal.length}）`);
assert(plan.removal[0].layer === plan.layers.length - 1, '拆模顺序从顶层开始（后支先拆）');

console.log('\n=== 60 天风蚀推演（风暴序列，种子固定）===');
const wx = builtinWeatherSequences()[0];
console.log(`序列: ${wx.name} seed=${wx.seed}，天数 ${wx.days.length}`);
const runOnce = (seed: number) => runErosion({
  vox: castle.vox.slice(), glue: castle.glue, grid: castle.grid, material: castle.material,
  sequence: wx, seed,
});
const t0 = Date.now();
const r1 = runOnce(20261204);
const ms1 = Date.now() - t0;
console.log(`首次运行耗时 ${ms1}ms（引擎自报 ${r1.durationMs}ms）；端到端预算 60000ms`);
console.log(`帧 ${r1.frames.length} 个:`, r1.frames.map((f) => `${f.label}:occ=${(f.occupied / 10000).toFixed(1)}万,loss=${f.removedCum},oh=${f.maxOverhangM},score=${f.stabilityScore},wet=${f.wet}`).join('\n  '));
const totalLost = r1.daily.reduce((s, d) => s + d.removed + d.collapsed, 0);
const windLost = r1.daily.reduce((s, d) => s + d.removed, 0);
const collapseLost = r1.daily.reduce((s, d) => s + d.collapsed, 0);
console.log(`60 天总损失 ${totalLost}（风蚀 ${windLost} + 坍塌 ${collapseLost}）；终态哈希 ${r1.finalHash}`);
const stormDays = r1.daily.filter((d) => d.collapsed > 0).length;
console.log(`发生坍塌的天数 ${stormDays}`);
assert(ms1 < 60_000, `60 天推演在 60s 内完成（${ms1}ms）`);
assert(r1.frames.length >= 9, `周帧数量 ≥ 9（${r1.frames.length}）`);
assert(totalLost > 0, '风暴序列产生可见风蚀/坍塌');

console.log('\n=== 可复现性（同种子第二次）===');
const r2 = runOnce(20261204);
const finalSame = r2.finalHash === r1.finalHash;
const framesSame = r2.frames.length === r1.frames.length && r2.frames.every((f, i) => f.hash === r1.frames[i].hash);
console.log(`终态哈希一致: ${finalSame}；逐帧哈希一致: ${framesSame}`);
assert(finalSame && framesSame, '同种子两次推演逐字节可复现');
const r3 = runOnce(999);
assert(r3.finalHash !== r1.finalHash, '不同种子产生不同结果（种子确实生效）');

console.log('\n=== 平稳序列对照 ===');
const calm = builtinWeatherSequences()[1];
const rc = runErosion({ vox: castle.vox.slice(), glue: castle.glue, grid: castle.grid, material: castle.material, sequence: calm, seed: 20261204 });
const calmLost = rc.daily.reduce((s, d) => s + d.removed + d.collapsed, 0);
console.log(`平稳序列损失 ${calmLost} vs 风暴序列 ${totalLost}`);
assert(calmLost < totalLost, '平稳序列损失显著小于风暴序列（模型对天气敏感）');

console.log('\n=== OBJ 体素化 ===');
const objText = readFileSync(resolve('public/samples/obelisk.obj'), 'utf8');
const og = { nx: 96, ny: 96, nz: 96, vs: 0.05 };
const ov = voxelizeObjText(objText, og);
let occObj = 0;
for (const v of ov) if (v) occObj++;
console.log(`方尖碑 OBJ -> ${occObj} 体素`);
assert(occObj > 500, `OBJ 导入体素化有效（${occObj} 体素）`);

console.log(`\n总耗时 ${Date.now() - tStart}ms`);
console.log(process.exitCode ? '\nSMOKE FAILED' : '\nSMOKE ALL PASSED');
