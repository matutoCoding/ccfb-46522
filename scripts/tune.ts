/* 临时调参脚本：遍历 作品×天气 组合（每次深拷贝新鲜场），输出周体积曲线 */
import { createBuiltinWorks } from '../src/core/testWorks';
import { generateWeather, WEATHER_PRESETS } from '../src/core/weather';
import { runSimulation } from '../src/core/simulation';
import { analyzeStability } from '../src/core/stability';
import type { FieldArrays } from '../src/core/types';

function fresh(w: ReturnType<typeof createBuiltinWorks>[number]): FieldArrays {
  return {
    occ: w.field.occ.slice(), glue: w.field.glue.slice(),
    wet: w.field.wet.slice(), wear: w.field.wear.slice(),
  };
}

const works = createBuiltinWorks();
for (const w of works) {
  const rep = analyzeStability(w.field, w.material);
  console.log(`\n===== ${w.name} score=${rep.score} maxCant=${rep.maxCantileverM} riskyFeat=${rep.riskySegmentCount} thin=${rep.thinVoxelCount}`);
  for (const p of WEATHER_PRESETS) {
    const weather = generateWeather(p.id, p.defaultSeed);
    const r = runSimulation(fresh(w), { seed: p.defaultSeed, days: 60, weather, material: w.material, collapse: true });
    const curve = r.weeks.map((wk) => `${wk.day}:${(wk.metric.volume / r.summary.initialVolume * 100).toFixed(1)}`).join(' ');
    console.log(`  [${p.id.padEnd(16)}] ${r.elapsedMs}ms loss=${String(r.summary.volumeLossPct).padStart(5)}% eroded=${String(r.summary.erodedTotal).padStart(6)} coll=${r.summary.collapsedTotal}/${r.summary.collapseEvents}`);
    console.log(`      curve ${curve}`);
  }
}
