// 页面五：风蚀推演 —— 60 天风向风速/降雨序列编辑、Worker 重算、周外形时间轴、
// 趋势图表、风罗盘、雨后质感/雨效、固定种子复现校验、Run 记录入库与恢复。
import { el, icon, toast, badge, statCard, svgEl } from '../ui/components';
import { idb } from '../data/db';
import { simClient, type ProgressInfo } from '../data/workerClient';
import { VoxelViewer } from '../three/VoxelViewer';
import { drawWeatherChart, drawErosionTrend } from '../ui/charts';
import { builtinWeatherSequences, generateWeather, summarizeWeather, windVector } from '../core/weather';
import { EROSION_ENGINE } from '../core/erosion';
import { downloadText, formatDuration, formatDate } from '../core/util';
import type { WorkRecord, WeatherSequence, ErosionResult, RunRecord, ErosionFrame } from '../core/types';

type AnyResult = ErosionResult | RunRecord;

export async function mountErosion(root: HTMLElement, workId: string): Promise<() => void> {
  const loadedWork = await idb.getWork(workId);
  if (!loadedWork) {
    root.appendChild(el('div', { class: 'page' }, el('div', { class: 'empty-state' }, el('h2', {}, '作品不存在'), el('a', { class: 'btn btn-primary', href: '#/' }, '返回作品库'))));
    return () => {};
  }
  const work: WorkRecord = loadedWork;

  const allSeq = await idb.listSequences();
  const builtins = builtinWeatherSequences();
  for (const b of builtins) if (!allSeq.some((s) => s.id === b.id)) allSeq.unshift(b);
  const runs = await idb.runsForWork(workId);

  let seq: WeatherSequence = cloneSeq(allSeq.find((s) => s.id === 'wx-20260715') ?? allSeq[0] ?? generateWeather(20260715));
  let erosionSeed = 20261204;
  let result: AnyResult | null = runs[0] ?? null;
  let frames: ErosionFrame[] = result?.frames ?? [];
  let frameIdx = 0;
  let playing = false;
  let playTimer: number | null = null;
  let frameSwitchTimer: number | null = null;
  let runBusy = false;
  let disposed = false;
  let weatherHover = -1;

  const page = el('div', { class: 'page page-erosion' });
  root.appendChild(page);

  page.appendChild(el('div', { class: 'page-header' },
    el('div', {},
      el('h1', { class: 'page-title' }, `风蚀推演 · ${work.name}`),
      el('p', { class: 'page-desc' }, '60 天（两个月）风向风速与降雨序列驱动自研体素风蚀模型；全部重算在 Web Worker 中执行，固定种子保证结果可复现，目标 60 天推演 1 分钟内完成。'),
    ),
    el('div', { class: 'header-actions' },
      el('a', { class: 'btn btn-ghost', href: `#/stability/${encodeURIComponent(workId)}` }, icon('shield', 16), '稳定性分析'),
      el('a', { class: 'btn btn-primary', href: `#/briefing/${encodeURIComponent(workId)}` }, icon('doc', 16), '写入交底'),
    ),
  ));

  // ---------- 配置 + 气象图 ----------
  const seqSelect = el('select', { class: 'input' }) as HTMLSelectElement;
  const seedInput = el('input', { class: 'input input-sm', type: 'number', value: String(erosionSeed), style: { width: '120px' } }) as HTMLInputElement;
  const genSeedInput = el('input', { class: 'input input-sm', type: 'number', value: '20260715', style: { width: '110px' } }) as HTMLInputElement;
  const runBtn = el('button', { class: 'btn btn-primary', id: 'run-btn' }, icon('wind', 16), '开始 60 天推演') as HTMLButtonElement;
  const progressWrap = el('div', { class: 'run-progress', hidden: true },
    el('div', { class: 'progress-track' }, el('div', { class: 'progress-bar', id: 'erosion-bar', style: { width: '0%' } })),
    el('div', { class: 'progress-text', id: 'erosion-progress-text' }, '准备中…'),
  );
  const verifyBox = el('div', { class: 'verify-box', id: 'verify-box' });

  const weatherCanvas = el('canvas', { class: 'chart-canvas', id: 'weather-chart' }) as HTMLCanvasElement;
  const weatherHoverTip = el('div', { class: 'chart-hover-info', id: 'weather-hover-info' }, '移动鼠标查看逐日数据');

  const configCard = el('div', { class: 'card erosion-config-card' },
    el('div', { class: 'card-head' }, el('h2', {}, '推演配置'), badge(EROSION_ENGINE, 'green')),
    el('div', { class: 'form-stack' },
      el('label', { class: 'form-field' }, el('span', {}, '天气序列'), seqSelect),
      el('div', { class: 'form-row' },
        el('label', { class: 'form-field grow' }, el('span', {}, '风蚀随机种子（复现用）'), seedInput),
      ),
      el('div', { class: 'form-row' },
        el('label', { class: 'form-field grow' }, el('span', {}, '天气序列种子（重新生成）'), genSeedInput),
        el('button', { class: 'btn btn-ghost btn-sm', onClick: () => regenerateSeq() }, icon('refresh', 14), '重新生成'),
      ),
      el('div', { class: 'seq-summary', id: 'seq-summary' }),
      runBtn,
      progressWrap,
      verifyBox,
    ),
  );

  const weatherCard = el('div', { class: 'card' },
    el('div', { class: 'card-head' }, el('h2', {}, '60 天气象序列'), badge('可在下方表格编辑', 'gray')),
    weatherCanvas,
    weatherHoverTip,
  );

  const configGrid = el('div', { class: 'erosion-config-grid' }, configCard, weatherCard);
  page.appendChild(configGrid);

  // 序列下拉
  function fillSeqSelect(): void {
    seqSelect.innerHTML = '';
    for (const s of allSeq) {
      seqSelect.appendChild(el('option', { value: s.id }, s.name + (s.builtin ? '（预设）' : '（自定义）')) as HTMLOptionElement);
    }
    if (!allSeq.some((s) => s.id === seq.id)) allSeq.push(seq);
    seqSelect.appendChild(el('option', { value: seq.id }, `${seq.name}（当前编辑）`)) as HTMLOptionElement;
    seqSelect.value = seq.id;
  }
  fillSeqSelect();
  seqSelect.addEventListener('change', () => {
    const found = allSeq.find((s) => s.id === seqSelect.value);
    if (found) { seq = cloneSeq(found); renderWeather(); renderSeqSummary(); buildWeatherTable(); }
  });

  function regenerateSeq(): void {
    const seed = Number(genSeedInput.value) || 1;
    const stormy = !seq.name.includes('平稳');
    seq = generateWeather(seed, { stormy, monsoonDir: stormy ? 135 : 160, baseSpeed: stormy ? 6.8 : 5.2 });
    seq.id = `wx-custom-${seed}-${Date.now().toString(36)}`;
    allSeq.push(seq);
    fillSeqSelect();
    renderWeather(); renderSeqSummary(); buildWeatherTable();
    toast('已按新种子生成天气序列', 'ok');
  }

  function renderSeqSummary(): void {
    const s = summarizeWeather(seq);
    const box = document.getElementById('seq-summary');
    if (!box) return;
    box.innerHTML = '';
    box.appendChild(el('div', { class: 'seq-summary-row' }, el('span', {}, '平均风速'), el('b', {}, `${s.avgSpeed} m/s`)));
    box.appendChild(el('div', { class: 'seq-summary-row' }, el('span', {}, '最大阵风'), el('b', { class: 'text-red' }, `${s.maxGust} m/s`)));
    box.appendChild(el('div', { class: 'seq-summary-row' }, el('span', {}, '总降雨'), el('b', {}, `${s.totalRain} mm`)));
    box.appendChild(el('div', { class: 'seq-summary-row' }, el('span', {}, '大风日(≥14m/s)'), el('b', { class: s.stormDays > 5 ? 'text-red' : '' }, `${s.stormDays} 天`)));
    box.appendChild(el('div', { class: 'seq-summary-row' }, el('span', {}, '主导风向'), el('b', {}, `${s.dominantDir}°`)));
  }
  renderSeqSummary();

  function renderWeather(): void {
    drawWeatherChart(weatherCanvas, seq.days, weatherHover);
  }
  renderWeather();

  weatherCanvas.addEventListener('mousemove', (e) => {
    const rect = weatherCanvas.getBoundingClientRect();
    const padL = 42, padR = 42;
    const pw = rect.width - padL - padR;
    const d = Math.round(((e.clientX - rect.left - padL) / pw) * 59);
    weatherHover = Math.max(0, Math.min(59, d));
    renderWeather();
    const day = seq.days[weatherHover];
    weatherHoverTip.textContent = `第 ${day.day + 1} 天：风向 ${day.dir}° · 风速 ${day.speed} m/s · 阵风 ${day.gust} m/s · 降雨 ${day.rain} mm · 气温 ${day.temp}℃`;
  });
  weatherCanvas.addEventListener('mouseleave', () => { weatherHover = -1; renderWeather(); weatherHoverTip.textContent = '移动鼠标查看逐日数据'; });

  // ---------- 天气编辑表 ----------
  const weatherTableBody = el('tbody');
  const weatherDetails = el('details', { class: 'card weather-editor' },
    el('summary', { class: 'card-head summary-head' }, el('h2', {}, '逐日序列编辑（60 天，可直接改值驱动推演）'), badge('修改后图表即时刷新', 'gray')),
    el('div', { class: 'table-scroll weather-table-scroll' },
      el('table', { class: 'data-table data-table-dense weather-table' },
        el('thead', {}, el('tr', {},
          el('th', {}, '天'), el('th', {}, '风向°'), el('th', {}, '风速m/s'), el('th', {}, '阵风'), el('th', {}, '降雨mm'), el('th', {}, '气温℃'),
        )),
        weatherTableBody,
      ),
    ),
    el('div', { class: 'weather-editor-actions' },
      el('button', { class: 'btn btn-ghost btn-sm', onClick: () => { seq = cloneSeq(builtinWeatherSequences()[0]); fillSeqSelect(); renderWeather(); renderSeqSummary(); buildWeatherTable(); } }, icon('refresh', 14), '恢复默认风暴序列'),
      el('button', { class: 'btn btn-ghost btn-sm', onClick: () => void saveSeqAs() }, icon('save', 14), '另存为我的序列'),
    ),
  );
  page.appendChild(weatherDetails);

  function buildWeatherTable(): void {
    weatherTableBody.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const d of seq.days) {
      const mkInput = (field: 'dir' | 'speed' | 'gust' | 'rain' | 'temp', step: string) => {
        const inp = el('input', {
          class: 'cell-input', type: 'number', step, value: String(d[field]),
          onInput: () => {
            const v = Number(inp.value);
            if (Number.isFinite(v)) { d[field] = v; renderWeather(); renderSeqSummary(); }
          },
        }) as HTMLInputElement;
        return inp;
      };
      frag.appendChild(el('tr', {},
        el('td', { class: 'cell-seq' }, `D${d.day + 1}`),
        el('td', {}, mkInput('dir', '1')),
        el('td', {}, mkInput('speed', '0.1')),
        el('td', {}, mkInput('gust', '0.1')),
        el('td', {}, mkInput('rain', '0.1')),
        el('td', {}, mkInput('temp', '0.1')),
      ));
    }
    weatherTableBody.appendChild(frag);
  }
  buildWeatherTable();

  async function saveSeqAs(): Promise<void> {
    const name = `自定义序列 ${new Date().toLocaleString()}`;
    seq.id = `wx-user-${Date.now().toString(36)}`;
    seq.name = name;
    seq.builtin = false;
    await idb.putSequence(seq);
    allSeq.push(seq);
    fillSeqSelect();
    toast('天气序列已保存到 IndexedDB', 'ok');
  }

  // ---------- 结果舞台 ----------
  const trendCanvas = el('canvas', { class: 'chart-canvas' });
  const frameSlider = el('input', { type: 'range', min: 0, max: Math.max(0, frames.length - 1), value: 0, class: 'slider timeline-slider' }) as HTMLInputElement;
  const playFrameBtn = el('button', { class: 'btn btn-primary btn-sm', onClick: () => toggleFramePlay() }, icon('play', 15), '播放周外形');
  const frameLabel = el('div', { class: 'timeline-label', id: 'frame-label' }, frames[0]?.label ?? '—');

  const frameStats = el('div', { class: 'frame-stats' },
    statCard('当周实沙体素', el('span', { id: 'fs-occupied' }, '—'), '体'),
    statCard('累计风蚀+坍塌', el('span', { id: 'fs-lost' }, '—'), '体', 'red'),
    statCard('最大悬挑', el('span', { id: 'fs-oh' }, '—'), '米', 'orange'),
    statCard('稳定性评分', el('span', { id: 'fs-score' }, '—'), '0-100', 'green'),
  );

  const compass = el('div', { class: 'compass-wrap' },
    svgEl('svg', { class: 'compass', viewBox: '0 0 120 120', id: 'wind-compass' },
      svgEl('circle', { cx: 60, cy: 60, r: 52, class: 'compass-ring' }),
      svgEl('text', { x: 60, y: 16, 'text-anchor': 'middle', class: 'compass-dir' }, 'N'),
      svgEl('text', { x: 108, y: 64, 'text-anchor': 'middle', class: 'compass-dir' }, 'E'),
      svgEl('text', { x: 60, y: 112, 'text-anchor': 'middle', class: 'compass-dir' }, 'S'),
      svgEl('text', { x: 12, y: 64, 'text-anchor': 'middle', class: 'compass-dir' }, 'W'),
      svgEl('g', { id: 'compass-arrow' },
        svgEl('path', { d: 'M60 22 L52 62 L60 56 L68 62 Z', class: 'compass-arrow' }),
        svgEl('circle', { cx: 60, cy: 60, r: 4, class: 'compass-hub' }),
      ),
    ),
    el('div', { class: 'compass-meta', id: 'compass-meta' }, '—'),
  );

  const reproPanel = el('div', { class: 'card repro-card' },
    el('div', { class: 'card-head' }, el('h3', {}, '可复现性'), badge('确定性引擎', 'green')),
    el('dl', { class: 'repro-dl' },
      dlRow('引擎', EROSION_ENGINE),
      dlRow('种子', String(erosionSeed), 'rp-seed'),
      dlRow('配置指纹', el('span', { id: 'rp-fp', class: 'cell-mono' }, result ? fpOf(result) : '—')),
      dlRow('终态哈希', el('span', { id: 'rp-hash', class: 'cell-mono' }, result?.finalHash?.slice(0, 16) ?? '—')),
      dlRow('耗时', result ? formatDuration(result.durationMs) : '—'),
    ),
    el('button', { class: 'btn btn-ghost btn-sm', id: 'verify-btn', onClick: () => void verifyReproduce() }, icon('refresh', 14), '同参数再跑一次并比对哈希'),
    verifyBox,
  );

  const viewport = el('div', { class: 'erosion-viewport' });
  const viewer = new VoxelViewer(viewport);
  // 先展示当前作品模型
  void viewer.setModelAsync(work.grid, work.vox, work.glue, { colorSalt: hashWork(work.id) }, () => {}).then(() => viewer.frameModel());

  const stageCard = el('div', { class: 'card viewer-card erosion-stage-card' },
    viewport,
    el('div', { class: 'timeline-bar' }, playFrameBtn, frameSlider, frameLabel),
  );

  const resultArea = el('section', { class: 'result-area' },
    el('div', { class: 'erosion-stage-grid' },
      stageCard,
      el('aside', { class: 'erosion-side' }, frameStats, compass, reproPanel),
    ),
    el('div', { class: 'card' },
      el('div', { class: 'card-head' }, el('h2', {}, '推演趋势'), badge('周损失柱 + 周稳定分线', 'gray')),
      trendCanvas,
    ),
    el('div', { class: 'card' },
      el('div', { class: 'card-head' }, el('h2', {}, '历史推演记录'),
        el('button', { class: 'btn btn-ghost btn-sm', onClick: () => exportMetrics() }, icon('download', 14), '导出指标 JSON'),
      ),
      el('div', { class: 'table-scroll' },
        el('table', { class: 'data-table' },
          el('thead', {}, el('tr', {}, el('th', {}, '时间'), el('th', {}, '序列'), el('th', {}, '种子'), el('th', {}, '耗时'), el('th', {}, '终态哈希'), el('th', {}, '操作'))),
          el('tbody', { id: 'runs-tbody' }),
        ),
      ),
    ),
  );
  page.appendChild(resultArea);

  // 恢复已有结果
  if (result) {
    frameSlider.max = String(Math.max(0, frames.length - 1));
    showFrame(0);
    drawErosionTrend(trendCanvas, result.daily, frames);
    renderRunsTable();
    toast(`已恢复最近一次推演（${formatDate((result as RunRecord).createdAt ?? work.updatedAt)}）`, 'info');
  } else {
    frameLabel.textContent = '运行推演后生成周帧';
    renderRunsTable();
  }

  function dlRow(k: string, v: ChildNode | string, id?: string): HTMLElement {
    const dd = el('dd', id ? { id } : {}, v);
    return el('div', { class: 'repro-row' }, el('dt', {}, k), dd);
  }

  function renderRunsTable(): void {
    const tbody = document.getElementById('runs-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    const list = runs;
    if (list.length === 0) {
      tbody.appendChild(el('tr', {}, el('td', { colspan: 6, class: 'empty-cell' }, '暂无推演记录，点击上方“开始 60 天推演”')));
      return;
    }
    for (const r of list) {
      tbody.appendChild(el('tr', {},
        el('td', {}, formatDate(r.createdAt)),
        el('td', {}, r.sequenceName),
        el('td', { class: 'cell-mono' }, String(r.seed)),
        el('td', {}, formatDuration(r.durationMs)),
        el('td', { class: 'cell-mono' }, r.finalHash.slice(0, 12)),
        el('td', {}, el('button', {
          class: 'btn btn-ghost btn-sm',
          onClick: () => { result = r; frames = r.frames; frameIdx = 0; frameSlider.max = String(frames.length - 1); frameSlider.value = '0'; showFrame(0); drawErosionTrend(trendCanvas, r.daily, frames); updateReproPanel(r); toast('已加载该次推演', 'ok'); },
        }, '加载')),
      ));
    }
  }

  function updateReproPanel(r: AnyResult): void {
    const fp = document.getElementById('rp-fp'); if (fp) fp.textContent = fpOf(r);
    const hh = document.getElementById('rp-hash'); if (hh) hh.textContent = r.finalHash.slice(0, 16);
    const seedEl = document.getElementById('rp-seed'); if (seedEl) seedEl.textContent = String(r.seed);
  }

  // ---------- 帧展示 ----------
  function showFrame(idx: number): void {
    if (!frames.length) return;
    frameIdx = Math.max(0, Math.min(frames.length - 1, idx));
    const f = frames[frameIdx];
    frameSlider.value = String(frameIdx);
    frameLabel.textContent = `${f.label} · 第 ${f.day} 天`;
    const setText = (id: string, text: string) => { const n = document.getElementById(id); if (n) n.textContent = text; };
    setText('fs-occupied', `${(f.occupied / 10000).toFixed(1)} 万`);
    setText('fs-lost', `${(f.removedCum / 10000).toFixed(2)} 万`);
    setText('fs-oh', `${f.maxOverhangM.toFixed(2)} m`);
    const scoreEl = document.getElementById('fs-score');
    if (scoreEl) {
      scoreEl.textContent = String(f.stabilityScore);
      scoreEl.style.color = f.stabilityScore >= 85 ? '#2e9e63' : f.stabilityScore >= 60 ? '#d98a16' : '#d43d2a';
    }
    // 罗盘：取该帧对应最后一个模拟日的天气
    const dayIdx = Math.max(0, Math.min(seq.days.length - 1, f.day - 1));
    const wd = seq.days[dayIdx];
    const arrow = document.getElementById('compass-arrow');
    if (arrow) arrow.setAttribute('transform', `rotate(${wd.dir} 60 60)`);
    const meta = document.getElementById('compass-meta');
    if (meta) meta.innerHTML = `来向 ${wd.dir}°<br/>风速 ${wd.speed} m/s · 阵风 ${wd.gust}<br/>近3日雨 ${f.rainRecent} mm · 湿润度 ${(f.wet * 100) | 0}%`;
    // 雨效与湿润质感
    const rainIntensity = Math.max(f.wet * 0.35, Math.min(1, f.rainRecent / 35));
    const [wx, wz] = windVector(wd.dir);
    viewer.setRain(rainIntensity, [wx, wz]);
    viewer.setModelSync(work.grid, f.vox, work.glue, { wet: f.wet, colorSalt: hashWork(work.id) });
  }

  frameSlider.addEventListener('input', () => {
    if (frameSwitchTimer) window.clearTimeout(frameSwitchTimer);
    const idx = Number(frameSlider.value);
    frameSwitchTimer = window.setTimeout(() => showFrame(idx), 90);
  });

  function toggleFramePlay(): void {
    if (playing) { stopFramePlay(); return; }
    if (!frames.length) return;
    playing = true;
    playFrameBtn.innerHTML = ''; playFrameBtn.appendChild(icon('pause', 15)); playFrameBtn.appendChild(document.createTextNode('暂停'));
    playTimer = window.setInterval(() => {
      let next = frameIdx + 1;
      if (next >= frames.length) next = 0;
      showFrame(next);
    }, 1100);
  }
  function stopFramePlay(): void {
    playing = false;
    if (playTimer !== null) { window.clearInterval(playTimer); playTimer = null; }
    playFrameBtn.innerHTML = ''; playFrameBtn.appendChild(icon('play', 15)); playFrameBtn.appendChild(document.createTextNode('播放周外形'));
  }
  // 点击视口时不影响；页面清理时停止

  // ---------- 运行推演 ----------
  runBtn.addEventListener('click', () => { void runSimulation(); });

  async function runSimulation(): Promise<void> {
    if (runBusy) return;
    runBusy = true;
    runBtn.disabled = true;
    runBtn.classList.add('btn-loading');
    progressWrap.hidden = false;
    verifyBox.innerHTML = '';
    seedInput.value = seedInput.value || String(erosionSeed);
    erosionSeed = Number(seedInput.value) || 20261204;
    const bar = document.getElementById('erosion-bar') as HTMLElement;
    const txt = document.getElementById('erosion-progress-text') as HTMLElement;
    bar.style.width = '0%';
    txt.textContent = 'Worker 初始化与表面集构建…';
    const t0 = performance.now();
    let lastUi = 0;
    const onProgress = (p: ProgressInfo) => {
      const pct = Math.round((p.day / p.total) * 100);
      bar.style.width = `${pct}%`;
      const now = performance.now();
      if (now - lastUi > 120 || p.day === p.total) {
        txt.textContent = `${p.phase}：第 ${p.day}/${p.total} 天（${pct}%）`;
        lastUi = now;
      }
    };
    try {
      const res = await simClient.runErosion({
        vox: work.vox, glue: work.glue, grid: work.grid, material: work.material,
        sequence: seq, seed: erosionSeed,
      }, onProgress);
      result = res; frames = res.frames; frameIdx = 0;
      frameSlider.max = String(frames.length - 1); frameSlider.value = '0';
      showFrame(0);
      drawErosionTrend(trendCanvas, res.daily, frames);
      updateReproPanel(res);
      // 持久化 RunRecord
      const rec: RunRecord = {
        id: `run-${Date.now().toString(36)}`,
        workId, createdAt: Date.now(),
        seed: res.seed, engine: res.engine,
        sequenceId: seq.id, sequenceName: res.sequenceName,
        fingerprint: res.configFingerprint, durationMs: res.durationMs,
        finalHash: res.finalHash, daily: res.daily, frames: res.frames,
      };
      await idb.putRun(rec);
      runs.unshift(rec);
      renderRunsTable();
      const secs = (performance.now() - t0) / 1000;
      const lost = res.daily.reduce((s, d) => s + d.removed + d.collapsed, 0);
      txt.textContent = `完成：引擎耗时 ${formatDuration(res.durationMs)}，端到端 ${secs.toFixed(1)}s；共蚀去/坍塌 ${lost.toLocaleString()} 体素，${frames.length} 个周帧。`;
      bar.style.width = '100%';
      toast(`推演完成（${formatDuration(res.durationMs)}，${frames.length} 周帧，哈希 ${res.finalHash.slice(0, 8)}）`, 'ok', 5200);
    } catch (e) {
      txt.textContent = `推演失败：${e instanceof Error ? e.message : String(e)}`;
      toast('风蚀推演失败，详见进度区', 'err', 6000);
    } finally {
      runBusy = false;
      runBtn.disabled = false;
      runBtn.classList.remove('btn-loading');
    }
  }

  // ---------- 复现校验 ----------
  async function verifyReproduce(): Promise<void> {
    if (!result) { toast('请先运行一次推演', 'warn'); return; }
    const btn = document.getElementById('verify-btn') as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    verifyBox.innerHTML = '';
    verifyBox.appendChild(el('div', { class: 'verify-running' }, el('span', { class: 'spinner spinner-sm' }), ' 正在用相同种子与序列重算…'));
    try {
      const rerun = await simClient.runErosion({
        vox: work.vox, glue: work.glue, grid: work.grid, material: work.material,
        sequence: seq, seed: result.seed,
      });
      const sameFinal = rerun.finalHash === result.finalHash;
      const frameSame = rerun.frames.length === frames.length && rerun.frames.every((f, i) => f.hash === frames[i].hash);
      const ok = sameFinal && frameSame;
      verifyBox.innerHTML = '';
      verifyBox.appendChild(el('div', { class: `verify-result verify-${ok ? 'ok' : 'bad'}` },
        icon(ok ? 'check' : 'warn', 18),
        ok
          ? `复现成功：两次运行终态哈希一致（${rerun.finalHash.slice(0, 16)}…），${rerun.frames.length} 个周帧哈希全部相同。`
          : `复现不一致：终态 ${sameFinal ? '一致' : '不同'}，周帧 ${frameSame ? '一致' : '存在差异'}。`));
      toast(ok ? '确定性校验通过：结果可复现' : '复现校验发现差异', ok ? 'ok' : 'err', 6000);
    } catch (e) {
      verifyBox.innerHTML = '';
      verifyBox.appendChild(el('div', { class: 'verify-result verify-bad' }, icon('warn', 18), `复现失败：${e instanceof Error ? e.message : String(e)}`));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function exportMetrics(): void {
    if (!result) return;
    const payload = {
      work: { id: work.id, name: work.name, grid: work.grid, material: work.material },
      engine: result.engine, seed: result.seed, fingerprint: fpOf(result),
      finalHash: result.finalHash, durationMs: result.durationMs,
      sequence: { id: seq.id, name: seq.name, days: seq.days },
      frameStats: frames.map((f) => ({ day: f.day, label: f.label, occupied: f.occupied, removedCum: f.removedCum, maxOverhangM: f.maxOverhangM, thinMinM: f.thinMinM, stabilityScore: f.stabilityScore, wet: f.wet, hash: f.hash })),
      daily: result.daily,
    };
    downloadText(`${work.name}-风蚀推演指标.json`, JSON.stringify(payload, null, 2), 'application/json');
    toast('指标 JSON 已导出', 'ok');
  }

  // ---------- 清理 ----------
  return () => {
    disposed = true;
    stopFramePlay();
    if (frameSwitchTimer) window.clearTimeout(frameSwitchTimer);
    viewer.dispose();
    void disposed;
  };
}

function cloneSeq(s: WeatherSequence): WeatherSequence {
  return { ...s, days: s.days.map((d) => ({ ...d })) };
}

/** ErosionResult 用 configFingerprint；IDB 的 RunRecord 用 fingerprint */
function fpOf(r: AnyResult): string {
  return 'configFingerprint' in r ? r.configFingerprint : r.fingerprint;
}

function hashWork(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
