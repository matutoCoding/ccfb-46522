/**
 * 核心算法基准与自检（Node 下经 esbuild 打包运行：npm run bench）。
 *
 * 验证项：
 *  1. 体素网格规模 >= 200 万；
 *  2. 三套自造测试作品均可生成；
 *  3. 60 天推演在 60s 内完成（用户硬性指标），并打印实际耗时；
 *  4. 同一配置两次运行 resultHash 完全一致（可复现）；
 *  5. 稳定性分析能检出城堡悬挑 / 浪件薄壁；
 *  6. OBJ 解析 + 体素化 + 内部填充链路可用。
 */
import { createBuiltinWorks } from '../src/core/testWorks';
import { generateWeather } from '../src/core/weather';
import { runSimulation, runTwiceForVerify } from '../src/core/simulation';
import { analyzeStability } from '../src/core/stability';
import { voxelizeObjText } from '../src/core/obj';
import { INNER_CELLS, CELLS } from '../src/core/grid';

function ms(): number {
  return performance.now();
}

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`❌ ASSERT FAIL: ${msg}`);
    process.exitCode = 1;
  } else {
    console.log(`✅ ${msg}`);
  }
}

function main(): void {
  console.log('========================================================');
  console.log(' 沙铸系统 · 核心基准 / 可复现自检');
  console.log('========================================================');
  console.log(`内网格体素: ${INNER_CELLS.toLocaleString()} (128^3)；填充数组: ${CELLS.toLocaleString()}`);
  assert(INNER_CELLS >= 2_000_000, '体素规模不少于两百万');

  const works = createBuiltinWorks();
  assert(works.length === 3, '生成三套测试作品');
  for (const w of works) {
    const n = w.field.countSolid();
    const b = w.field.bounds();
    console.log(`  - ${w.name}: 实心 ${n.toLocaleString()} 体素, 包围盒 y ${b?.minY}..${b?.maxY}`);
    assert(n > 20000, `${w.id} 实心体素量充足 (${n})`);
  }

  // ---- 稳定性分析（城堡：应检出超限悬挑） ----
  const castle = works[0];
  let t = ms();
  const repCastle = analyzeStability(castle.field, castle.material);
  const analyzeMs = ms() - t;
  console.log(`\n[稳定性] 城堡分析耗时 ${analyzeMs.toFixed(1)}ms；评分 ${repCastle.score}；最大悬挑 ${repCastle.maxCantileverM}m；风险段 ${repCastle.riskySegmentCount}；薄壁体素 ${repCastle.thinVoxelCount}`);
  assert(repCastle.maxCantileverM >= 0.8, `城堡设计含 ~0.96m 超限悬挑（实测最大 ${repCastle.maxCantileverM}m）`);
  assert(repCastle.riskySegmentCount > 0, '城堡至少 1 个超限风险段（标红依据）');

  const wave = works[1];
  const repWave = analyzeStability(wave.field, wave.material);
  console.log(`[稳定性] 涌浪分析：评分 ${repWave.score}；最大悬挑 ${repWave.maxCantileverM}m；薄壁 ${repWave.thinVoxelCount} 体素；最小壁厚 ${repWave.minThicknessM}m`);
  assert(repWave.thinVoxelCount > 0, '涌浪细浪脊被识别为薄壁');

  // ---- 60 天推演 + 复现双跑（城堡 / storm-pass） ----
  const weather = generateWeather(castle.weatherPresetId, castle.weatherSeed);
  const config = {
    seed: castle.weatherSeed,
    days: 60,
    weather,
    material: castle.material,
    collapse: true,
  };
  console.log(`\n[推演] 城堡 × ${castle.weatherPresetId} × seed ${castle.weatherSeed}（含双跑复现校验）…`);
  t = ms();
  const verify = runTwiceForVerify(castle.field.toJSON(), config);
  const totalMs = ms() - t;
  const r = verify.a;
  console.log(`  双跑总耗时 ${totalMs.toFixed(0)}ms；单次引擎耗时 ${r.elapsedMs}ms`);
  console.log(`  resultHash A=${r.resultHash} B=${verify.b.resultHash} 一致=${verify.reproducible}`);
  console.log(`  体积 ${r.summary.initialVolume} -> ${r.summary.finalVolume}（损失 ${r.summary.volumeLossPct}%）`);
  console.log(`  风蚀移除 ${r.summary.erodedTotal}；坍塌 ${r.summary.collapsedTotal} 体素 / ${r.summary.collapseEvents} 事件；最大风速 ${r.summary.maxSpeed}；降雨 ${r.summary.totalRain}mm`);
  console.log(`  周快照数 ${r.weeks.length}（应为 10：W0..W8 + D60）`);
  for (const e of r.events.slice(0, 8)) {
    console.log(`    事件 D${e.day} ${e.kind} ${e.axis} ${e.lengthM.toFixed(2)}m 脱落 ${e.removedVoxels}`);
  }
  assert(r.elapsedMs < 60_000, `单次 60 天推演 < 60s（实测 ${r.elapsedMs}ms）`);
  assert(totalMs < 120_000, '双跑复现校验总耗时 < 120s');
  assert(verify.reproducible, '同配置两次推演 resultHash 完全一致（可复现）');
  assert(r.weeks.length === 10, '周外形快照为 10 个（每周 + 终态）');
  assert(r.summary.volumeLossPct > 0, '推演产生可见风蚀损失');

  // ---- 其余两套各跑一次（不同天气压力） ----
  for (const w of [works[1], works[2]]) {
    const ww = generateWeather(w.weatherPresetId, w.weatherSeed);
    t = ms();
    const rr = runSimulation(w.field.toJSON(), {
      seed: w.weatherSeed, days: 60, weather: ww, material: w.material, collapse: true,
    });
    const dt = ms() - t;
    console.log(`\n[推演] ${w.name} × ${w.weatherPresetId}: ${dt.toFixed(0)}ms（引擎 ${rr.elapsedMs}ms）；损失 ${rr.summary.volumeLossPct}%；坍塌事件 ${rr.summary.collapseEvents}；hash=${rr.resultHash}`);
    assert(rr.elapsedMs < 60_000, `${w.id} 推演 < 60s（${rr.elapsedMs}ms）`);
    assert(rr.resultHash.length === 8, '结果哈希为 8 位十六进制');
  }

  // ---- OBJ 链路（构造一个封闭立方体 OBJ） ----
  const boxObj = [
    'v 0 0 0', 'v 10 0 0', 'v 10 0 10', 'v 0 0 10',
    'v 0 10 0', 'v 10 10 0', 'v 10 10 10', 'v 0 10 10',
    'f 1 2 3 4', 'f 5 8 7 6', 'f 1 5 6 2', 'f 2 6 7 3', 'f 3 7 8 4', 'f 4 8 5 1',
  ].join('\n');
  const vox = voxelizeObjText(boxObj);
  const centerIdx = (() => {
    // 模型归一化后中心约在网格中部，抽样中心区域应有实心
    let n = 0;
    for (let y = 40; y < 88; y++) for (let z = 40; z < 88; z++) for (let x = 40; x < 88; x++) {
      const i = x + 1 + 130 * (y + 1 + 130 * (z + 1));
      if (vox.occ[i] === 1) n++;
    }
    return n;
  })();
  console.log(`\n[OBJ] 立方体 OBJ 体素化：${vox.triangles} 三角形 -> ${vox.voxels.toLocaleString()} 体素；中心区域实心 ${centerIdx.toLocaleString()}`);
  assert(vox.triangles === 12, 'OBJ 多边形三角扇解析为 12 三角形');
  assert(vox.voxels > 50000, `体素化 + 内部填充得到实体（${vox.voxels}）`);
  assert(centerIdx > 10000, '封闭网格内部被洪水填充为实心');

  console.log('\n========================================================');
  if (process.exitCode) {
    console.log(' 基准自检存在失败项 ❌');
  } else {
    console.log(' 全部基准与自检通过 ✅（性能与可复现指标满足要求）');
  }
  console.log('========================================================');
}

main();
