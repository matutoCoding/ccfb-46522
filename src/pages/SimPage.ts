/**
 * 风蚀推演页：
 *  - 4 套自造 60 天天气序列 + 种子再生 + 逐日微调（图表点击选中）；
 *  - Worker 执行 60 天推演，实时进度；结果含 9+1 个周外形快照；
 *  - 可复现校验（Worker 内同配置实跑两遍比对 resultHash）；
 *  - 体积 / 侵蚀 / 坍塌图表、周表、事件清单、周外形时间轴回放（含胶层/含水着色）。
 */
import { h, toast, sliderRow, badge, formatNumber } from '../ui/dom';
import { app, type WorkSession } from '../app/context';
import { navigate } from '../app/router';
import { compute } from '../app/computeClient';
import { VoxelViewer } from '../three/Viewer';
import { weatherChart, lineChart } from '../ui/charts';
import { generateWeather, WEATHER_PRESETS, weatherSummary, SIM_DAYS } from '../core/weather';
import type { WeatherDay, ColorMode } from '../core/types';
import type { SimResult, SimConfig } from '../core/simulation';

export function mountSim(root: HTMLElement, workId: string): () => void {
  root.classList.add('page-sim');
  root.innerHTML = '<div class="page-loading"><div class="spinner"></div><p>正在载入作品…</p></div>';

  let disposed = false;
  let viewer: VoxelViewer | null = null;
  let session: WorkSession | null = null;
  let weather: WeatherDay[] = [];
  let selectedDay = 0;
  let colorMode: ColorMode = 'normal';
  let currentResult: SimResult | null = app.latestRuns.get(workId) ?? null;
  let weekIdx = 0;
  let playTimer = 0;
  let tickTimer = 0;
  let runStart = 0;

  // ---- 配置区 ----
  const chartHost = h('div', { class: 'chart-host' });
  const dayEditorHost = h('div', { class: 'day-editor' });
  const progressBar = h('div', { class: 'progress-bar' }, h('div', { class: 'progress-fill', style: { width: '0%' } }));
  const progressMsg = h('div', { class: 'progress-msg', text: '就绪：选择天气序列后开始 60 天推演' });
  const elapsedLabel = h('span', { class: 'elapsed-label', text: '' });
  const runBtn = h('button', { class: 'btn btn-primary btn-lg', text: '▶ 开始 60 天风蚀推演' }) as HTMLButtonElement;
  const verifyBtn = h('button', { class: 'btn btn-secondary', text: '🔁 复现校验（重跑两遍比对）', disabled: 'true' }) as HTMLButtonElement;
  const verifyCard = h('div', { class: 'verify-card', html: '<span class="verify-idle">推演完成后可执行复现校验</span>' });

  const presetHost = h('div', { class: 'preset-grid' });
  const seedInput = h('input', { class: 'text-input seed-input', attrs: { type: 'number', value: '20260501' } }) as HTMLInputElement;

  const configCard = h('section', { class: 'card sim-config-card' },
    h('div', { class: 'card-head' }, h('h2', { text: '天气序列（自造 60 天 · 确定性生成）' }), h('div', { class: 'seed-row' },
      h('label', { class: 'form-label', text: '种子' }), seedInput,
      h('button', { class: 'btn btn-sm btn-ghost', text: '换随机种子', on: { click: () => { seedInput.value = String(Math.floor(Math.random() * 900000000) + 100000000); applySeed(); } } }),
      h('button', { class: 'btn btn-sm btn-secondary', text: '按种子重新生成', on: { click: () => applySeed() } }),
    )),
    presetHost,
    chartHost,
    h('div', { class: 'day-editor-row' }, h('div', { class: 'day-editor-title', text: '逐日微调（点击图表柱子选择日期）' }), dayEditorHost),
    h('div', { class: 'run-row' }, runBtn, verifyBtn, elapsedLabel, progressBar, progressMsg),
    verifyCard,
  );

  // ---- 结果区 ----
  const viewerHost = h('div', { class: 'viewer-host sim-viewer-host' });
  const weekScrub = h('input', { class: 'range week-scrub', attrs: { type: 'range', min: '0', max: '9', value: '0', disabled: 'true' } }) as HTMLInputElement;
  const weekLabel = h('div', { class: 'week-label', text: '尚未推演' });
  const playBtn = h('button', { class: 'btn btn-sm btn-secondary', text: '▶ 播放周外形', disabled: 'true' }) as HTMLButtonElement;
  const modeSeg = h('div', { class: 'seg-group' });
  for (const m of [{ id: 'normal', label: '真实质感' }, { id: 'glue', label: '胶层' }, { id: 'wet', label: '雨后含水' }] as Array<{ id: ColorMode; label: string }>) {
    modeSeg.appendChild(h('button', {
      class: `seg-btn ${m.id === colorMode ? 'active' : ''}`, text: m.label,
      on: {
        click: (e) => {
          colorMode = m.id;
          [...modeSeg.children].forEach((b) => b.classList.toggle('active', (b as HTMLElement).textContent === m.label));
          applyWeekView();
          void e;
        },
      },
    }));
  }
  const weekTabs = h('div', { class: 'week-tabs' });

  const viewerCard = h('section', { class: 'card sim-viewer-card' },
    h('div', { class: 'card-head' }, h('h2', { text: '每周外形回放' }), modeSeg),
    viewerHost,
    h('div', { class: 'week-controls' }, playBtn, weekScrub, weekLabel),
    weekTabs,
  );

  const resultsHost = h('div', { class: 'sim-results-side' });
  const resultsCard = h('section', { class: 'card sim-results-card' }, resultsHost);

  const exportBar = h('div', { class: 'sim-export-bar' },
    h('button', { class: 'btn btn-primary', text: '📄 生成 / 查看施工交底', on: { click: () => navigate({ name: 'briefing', id: workId }) } }),
    h('span', { class: 'muted', text: '交底书包含本周形、校验和、工序与风险清单，可导出 Markdown / JSON / 打印 PDF' }),
  );

  const page = h('div', { class: 'sim-page-inner' }, configCard, h('div', { class: 'sim-grid' }, viewerCard, resultsCard), exportBar);
  root.innerHTML = '';
  root.appendChild(page);

  // ---- 初始化会话与天气 ----
  void app.openWork(workId).then((s) => {
    if (disposed) return;
    session = s;
    seedInput.value = String(s.weatherSeed);
    weather = s.customWeather && s.customWeather.length === SIM_DAYS
      ? s.customWeather.map((d) => ({ ...d }))
      : generateWeather(s.weatherPresetId, s.weatherSeed);
    renderPresets();
    renderChart();
    renderDayEditor();

    viewer = new VoxelViewer(viewerHost);
    viewer.setSource(s.field, colorMode, s.material.sandColor);
    viewer.frameBounds(s.field.bounds());
    viewer.setOrbitEnabled(true);

    runBtn.addEventListener('click', () => void run(false));
    verifyBtn.addEventListener('click', () => void run(true));
    weekScrub.addEventListener('input', () => { weekIdx = Number(weekScrub.value); applyWeekView(); });
    playBtn.addEventListener('click', togglePlay);

    if (currentResult) {
      renderResults(currentResult);
      setupWeekControls(currentResult);
      applyWeekView();
      const vs = app.verifyState.get(workId);
      if (vs) renderVerify(vs);
    }
  }).catch((e) => {
    root.innerHTML = '';
    root.appendChild(h('div', { class: 'empty-state' }, h('h3', { text: '作品加载失败' }), h('p', { text: String(e) }), h('button', { class: 'btn btn-primary', text: '返回作品库', on: { click: () => navigate({ name: 'library' }) } })));
  });

  // ---- 天气配置 UI ----
  function renderPresets(): void {
    presetHost.innerHTML = '';
    for (const p of WEATHER_PRESETS) {
      const active = session?.weatherPresetId === p.id && !session?.customWeather;
      const card = h('button', {
        class: `preset-card ${active ? 'active' : ''}`,
        on: {
          click: () => {
            if (!session) return;
            session.weatherPresetId = p.id;
            session.weatherSeed = p.defaultSeed;
            session.customWeather = undefined;
            seedInput.value = String(p.defaultSeed);
            weather = generateWeather(p.id, p.defaultSeed);
            selectedDay = 0;
            renderPresets(); renderChart(); renderDayEditor();
            void app.saveSession(session, false);
            toast(`已切换天气序列：${p.name}`, 'info');
          },
        },
      }, h('strong', { text: p.name }), h('span', { text: p.description }));
      presetHost.appendChild(card);
    }
  }

  function applySeed(): void {
    if (!session) return;
    const seed = parseInt(seedInput.value, 10);
    if (!Number.isFinite(seed)) { toast('种子必须是整数', 'warn'); return; }
    session.weatherSeed = seed >>> 0;
    session.customWeather = undefined;
    const presetId = session.weatherPresetId;
    weather = generateWeather(presetId, session.weatherSeed);
    renderChart(); renderDayEditor();
    void app.saveSession(session, false);
    toast(`已用种子 ${session.weatherSeed} 重新生成天气序列`, 'success');
  }

  function renderChart(): void {
    chartHost.innerHTML = '';
    chartHost.appendChild(weatherChart(weather, selectedDay, (day) => {
      selectedDay = day;
      renderChart(); renderDayEditor();
    }));
    const ws = weatherSummary(weather);
    chartHost.appendChild(h('div', { class: 'weather-summary' },
      badge(`最大风速 ${ws.maxSpeed}m/s`, ws.maxSpeed >= 12 ? 'red' : 'blue'),
      badge(`平均 ${ws.avgSpeed}m/s`, 'gray'),
      badge(`累计降雨 ${ws.totalRain}mm`, 'blue'),
      badge(`大风日 ${ws.stormDays}`, ws.stormDays > 0 ? 'orange' : 'green'),
      badge(`雨日 ${ws.rainyDays}`, 'gray'),
      badge(`主导风向 ${ws.dominantDir}°`, 'sand'),
    ));
  }

  function renderDayEditor(): void {
    dayEditorHost.innerHTML = '';
    const d = weather[selectedDay];
    if (!d) return;
    const dir = sliderRow('风向（吹去方向 °）', 0, 360, 1, d.dirDeg, (v) => { d.dirDeg = Math.round(v * 10) / 10; markCustom(); renderChart(); }, (v) => `${v.toFixed(0)}°`);
    const spd = sliderRow('风速 m/s', 0, 30, 0.5, d.speed, (v) => { d.speed = Math.round(v * 10) / 10; markCustom(); renderChart(); }, (v) => v.toFixed(1));
    const rain = sliderRow('降雨 mm', 0, 80, 0.5, d.rainMm, (v) => { d.rainMm = Math.round(v * 10) / 10; markCustom(); renderChart(); }, (v) => v.toFixed(1));
    dayEditorHost.append(
      h('div', { class: 'day-editor-head' }, h('strong', { text: `第 ${d.day + 1} 天` }), h('span', { class: 'muted', text: `气温 ${d.tempC}℃` })),
      dir.row, spd.row, rain.row,
    );
  }

  function markCustom(): void {
    if (!session) return;
    session.customWeather = weather.map((d) => ({ ...d }));
    session.dirty = true;
    window.clearTimeout((markCustom as unknown as { t?: number }).t);
    (markCustom as unknown as { t?: number }).t = window.setTimeout(() => { void app.saveSession(session!, false); }, 1500);
  }

  // ---- 推演执行 ----
  function setRunning(running: boolean): void {
    runBtn.disabled = running;
    verifyBtn.disabled = running || !currentResult;
    runBtn.textContent = running ? '推演中…' : '▶ 开始 60 天风蚀推演';
  }

  async function run(verify: boolean): Promise<void> {
    if (!session || !viewer) return;
    stopPlay();
    setRunning(true);
    progressBar.querySelector<HTMLElement>('.progress-fill')!.style.width = '0%';
    progressMsg.textContent = verify ? '复现校验：Worker 内将同配置连续推演两遍…' : '正在 Worker 中推演 60 天…';
    runStart = performance.now();
    tickTimer = window.setInterval(() => {
      elapsedLabel.textContent = `已用 ${((performance.now() - runStart) / 1000).toFixed(1)}s`;
    }, 100);

    const config: SimConfig = {
      seed: session.weatherSeed,
      days: SIM_DAYS,
      weather: weather.map((d) => ({ ...d })),
      material: { ...session.material },
      collapse: true,
    };
    try {
      const outcome = await compute.simulate(session.field, config, {
        verify,
        onProgress: (pct, msg) => {
          progressBar.querySelector<HTMLElement>('.progress-fill')!.style.width = `${Math.round(pct * 100)}%`;
          progressMsg.textContent = msg;
        },
      });
      if (disposed) return;
      window.clearInterval(tickTimer);
      elapsedLabel.textContent = `推演耗时 ${outcome.result.elapsedMs}ms（上限 60000ms）`;
      progressBar.querySelector<HTMLElement>('.progress-fill')!.style.width = '100%';
      currentResult = outcome.result;
      app.latestRuns.set(workId, currentResult);

      if (outcome.verify) {
        app.verifyState.set(workId, {
          reproducible: outcome.verify.reproducible,
          hashA: outcome.verify.hashA, hashB: outcome.verify.hashB,
        });
        renderVerify(outcome.verify);
        await app.persistRun(workId, currentResult, outcome.verify.reproducible);
        toast(outcome.verify.reproducible ? '复现校验通过：两次结果哈希一致' : '复现校验失败：哈希不一致', outcome.verify.reproducible ? 'success' : 'error', 6000);
      } else {
        await app.persistRun(workId, currentResult, app.verifyState.get(workId)?.reproducible ?? null);
        toast(`推演完成：体积损失 ${currentResult.summary.volumeLossPct}%，结果哈希 ${currentResult.resultHash}`, 'success', 5200);
      }
      renderResults(currentResult);
      setupWeekControls(currentResult);
      weekIdx = currentResult.weeks.length - 1;
      weekScrub.value = String(weekIdx);
      applyWeekView();
      setRunning(false);
    } catch (e) {
      window.clearInterval(tickTimer);
      setRunning(false);
      progressMsg.textContent = `推演失败：${String(e)}`;
      toast(`推演失败：${e instanceof Error ? e.message : String(e)}`, 'error', 7000);
    }
  }

  function renderVerify(v: { reproducible: boolean; hashA: string; hashB: string }): void {
    verifyCard.innerHTML = '';
    verifyCard.className = `verify-card ${v.reproducible ? 'verify-ok' : 'verify-bad'}`;
    verifyCard.appendChild(h('div', { class: 'verify-title', html: v.reproducible ? '✅ 复现校验通过' : '❌ 复现校验不一致' }));
    verifyCard.appendChild(h('div', { class: 'verify-hash', text: `第 1 次 resultHash = ${v.hashA}` }));
    verifyCard.appendChild(h('div', { class: 'verify-hash', text: `第 2 次 resultHash = ${v.hashB}` }));
    verifyCard.appendChild(h('div', { class: 'muted small', text: '判定覆盖配置哈希、每日指标、9+1 个周外形指纹与坍塌事件；全部随机判定使用 (种子, 天, 体素下标) 无状态哈希。' }));
  }

  // ---- 结果渲染 ----
  function renderResults(r: SimResult): void {
    resultsHost.innerHTML = '';
    const s = r.summary;

    const hashCard = h('div', { class: 'result-hash-card' },
      h('div', { class: 'hash-line' }, h('span', { class: 'muted', text: 'configHash' }), h('code', { text: r.configHash })),
      h('div', { class: 'hash-line' }, h('span', { class: 'muted', text: 'resultHash' }), h('code', { text: r.resultHash })),
      h('div', { class: 'hash-line' }, h('span', { class: 'muted', text: '引擎 / 耗时' }), h('code', { text: `${r.algoVersion} · ${r.elapsedMs}ms` })),
    );
    resultsHost.appendChild(hashCard);

    const stats = h('div', { class: 'stat-grid-2' },
      badgeStat('初始体积', formatNumber(s.initialVolume), ''),
      badgeStat('终态体积', formatNumber(s.finalVolume), ''),
      badgeStat('体积损失', `${s.volumeLossPct}%`, s.volumeLossPct >= 8 ? 'red' : s.volumeLossPct >= 3 ? 'orange' : 'green'),
      badgeStat('风蚀移除', formatNumber(s.erodedTotal), 'blue'),
      badgeStat('坍塌体素', formatNumber(s.collapsedTotal), s.collapsedTotal > 0 ? 'red' : 'green'),
      badgeStat('坍塌事件', String(s.collapseEvents), s.collapseEvents > 0 ? 'orange' : 'green'),
    );
    resultsHost.appendChild(stats);

    resultsHost.appendChild(h('h3', { class: 'result-subtitle', text: '60 天体积曲线' }));
    resultsHost.appendChild(lineChart([{
      label: '实心体积（体素）', color: '#4f7cff', area: true,
      points: r.days.map((m) => [m.day, m.volume] as [number, number]),
    }], { yMax: s.initialVolume, xLabel: (x) => `D${Math.round(x)}` }));

    resultsHost.appendChild(h('h3', { class: 'result-subtitle', text: '每日侵蚀与坍塌' }));
    resultsHost.appendChild(lineChart([
      { label: '风蚀/雨蚀移除', color: '#e8552f', points: r.days.map((m) => [m.day, m.eroded] as [number, number]) },
      { label: '结构坍塌', color: '#7c3aed', points: r.days.map((m) => [m.day, m.collapsed] as [number, number]) },
    ], { xLabel: (x) => `D${Math.round(x)}` }));

    // 周表
    resultsHost.appendChild(h('h3', { class: 'result-subtitle', text: '每周外形指标' }));
    const tableWrap = h('div', { class: 'table-wrap' });
    const table = h('table', { class: 'data-table' });
    table.appendChild(h('thead', {}, h('tr', {},
      h('th', { text: '周' }), h('th', { text: '天' }), h('th', { text: '体积' }), h('th', { text: '周损失' }),
      h('th', { text: '最大悬挑m' }), h('th', { text: '坍塌' }))));
    const tbody = h('tbody');
    r.weeks.forEach((wk, i) => {
      const prevVol = i === 0 ? s.initialVolume : r.weeks[i - 1].metric.volume;
      const loss = i === 0 ? '—' : `${(((prevVol - wk.metric.volume) / prevVol) * 100).toFixed(1)}%`;
      const tr = h('tr', { class: i === weekIdx ? 'row-active' : '', on: { click: () => { weekIdx = i; weekScrub.value = String(i); applyWeekView(); markWeekRows(); } } },
        h('td', { text: `W${wk.week}` }), h('td', { text: String(wk.day) }),
        h('td', { text: formatNumber(wk.metric.volume) }), h('td', { text: loss }),
        h('td', { text: wk.metric.maxCantileverM.toFixed(2) }),
        h('td', { text: String(wk.metric.collapsed) }));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    resultsHost.appendChild(tableWrap);

    // 事件
    resultsHost.appendChild(h('h3', { class: 'result-subtitle', text: `坍塌 / 断裂事件（${r.events.length}）` }));
    if (r.events.length === 0) {
      resultsHost.appendChild(h('div', { class: 'empty-inline', text: '本次序列下未发生结构坍塌；外形变化以风蚀后退为主。' }));
    } else {
      const evList = h('div', { class: 'event-list' });
      for (const e of r.events.slice(0, 30)) {
        evList.appendChild(h('div', { class: `event-row ${e.kind === 'cantilever' ? 'high' : 'medium'}` },
          h('span', { class: 'event-day', text: `D${e.day}` }),
          h('span', { class: 'event-kind', text: e.kind === 'cantilever' ? '悬挑坍塌' : '拱跨断裂' }),
          h('span', { class: 'event-detail', text: `${e.axis.toUpperCase()} 向 ${e.lengthM.toFixed(2)}m 段 · 脱落 ${formatNumber(e.removedVoxels)} 体素 · 坐标(${e.x},${e.y},${e.z})` }),
        ));
      }
      resultsHost.appendChild(evList);
    }
  }

  function markWeekRows(): void {
    resultsHost.querySelectorAll('tbody tr').forEach((tr, i) => tr.classList.toggle('row-active', i === weekIdx));
  }

  function setupWeekControls(r: SimResult): void {
    weekScrub.max = String(r.weeks.length - 1);
    weekScrub.disabled = false;
    playBtn.disabled = false;
    weekTabs.innerHTML = '';
    r.weeks.forEach((wk, i) => {
      const b = h('button', {
        class: `week-tab ${i === weekIdx ? 'active' : ''}`,
        text: `W${wk.week}·D${wk.day}`,
        on: { click: () => { stopPlay(); weekIdx = i; weekScrub.value = String(i); applyWeekView(); } },
      });
      weekTabs.appendChild(b);
    });
  }

  function applyWeekView(): void {
    if (!viewer || !session || !currentResult) {
      if (viewer && session) viewer.setSource(session.field, colorMode, session.material.sandColor);
      weekLabel.textContent = '设计方案（未推演）';
      return;
    }
    const wk = currentResult.weeks[Math.min(weekIdx, currentResult.weeks.length - 1)];
    viewer.setSource(
      { occ: wk.occ, wear: wk.wear, wet: wk.wet, glue: currentResult.finalField.glue },
      colorMode,
      session.material.sandColor,
    );
    const s = currentResult.summary;
    const loss = ((s.initialVolume - wk.metric.volume) / s.initialVolume) * 100;
    weekLabel.innerHTML = `第 ${wk.week} 周 / 第 ${wk.day} 天 · 体积 ${formatNumber(wk.metric.volume)} · 累计损失 ${loss.toFixed(1)}% · 当日风速 ${wk.metric.speed}m/s 雨 ${wk.metric.rainMm}mm`;
    [...weekTabs.children].forEach((b, i) => b.classList.toggle('active', i === weekIdx));
    markWeekRows();
  }

  function togglePlay(): void {
    if (playTimer) { stopPlay(); return; }
    playBtn.textContent = '⏸ 暂停';
    playTimer = window.setInterval(() => {
      if (!currentResult) return;
      weekIdx = (weekIdx + 1) % currentResult.weeks.length;
      weekScrub.value = String(weekIdx);
      applyWeekView();
    }, 1100);
  }
  function stopPlay(): void {
    if (playTimer) { window.clearInterval(playTimer); playTimer = 0; }
    playBtn.textContent = '▶ 播放周外形';
  }

  return () => {
    disposed = true;
    stopPlay();
    window.clearInterval(tickTimer);
    viewer?.dispose();
  };
}

function badgeStat(label: string, value: string, tone: '' | 'red' | 'orange' | 'green' | 'blue'): HTMLElement {
  return h('div', { class: `stat-card ${tone ? `tone-${tone}` : ''}` },
    h('div', { class: 'stat-label', text: label }),
    h('div', { class: 'stat-value', text: value }),
  );
}
