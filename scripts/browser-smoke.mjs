// 浏览器端到端冒烟（Playwright + 系统 Chrome/Edge，SwiftShader WebGL）。
// 用法：先启动 `npx vite --port 5191 --strictPort`，再 `node scripts/browser-smoke.mjs`
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5191';
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const errors = [];
const consoleErrors = [];
const assert = (cond, msg) => {
  if (!cond) { console.error('❌ BROWSER ASSERT FAILED:', msg); errors.push(msg); }
  else console.log('✅', msg);
};

const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
page.on('pageerror', (e) => { errors.push('pageerror: ' + e.message); console.error('💥 pageerror:', e.message); });
page.on('console', (m) => { if (m.type() === 'error') { consoleErrors.push(m.text()); console.error('💬 console.error:', m.text().slice(0, 300)); } });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // ---------- 作品库 ----------
  await page.goto(BASE + '/#/', { waitUntil: 'networkidle' });
  await page.waitForSelector('.work-card', { timeout: 30000 });
  await sleep(1500); // 缩略图绘制
  const cards = await page.locator('.work-card').count();
  assert(cards >= 3, `作品库渲染 ≥3 张卡片（${cards}）`);
  const castleCard = page.locator('.work-card', { hasText: '望海城堡' }).first();
  assert(await castleCard.count() === 1, '内置旗舰「望海城堡」卡片存在');
  const thumbPixels = await page.evaluate(() => {
    const cv = document.querySelector('.work-card canvas.thumb-canvas');
    if (!cv) return 0;
    const ctx = cv.getContext('2d');
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let nonBg = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) nonBg++;
    return nonBg;
  });
  assert(thumbPixels > 5000, `缩略图已绘制（非透明像素 ${thumbPixels}）`);

  // ---------- 造型编辑 ----------
  await page.goto(BASE + '/#/edit/builtin-castle', { waitUntil: 'networkidle' });
  await page.waitForSelector('.editor-canvas', { timeout: 30000 });
  await page.waitForSelector('#vp-loading', { state: 'detached', timeout: 60000 }).catch(() => {});
  await sleep(3000); // 分块网格构建
  const canvasSize = await page.locator('.editor-canvas').evaluate((c) => ({ w: c.clientWidth, h: c.clientHeight }));
  assert(canvasSize.w > 400 && canvasSize.h > 300, `编辑视口 canvas 尺寸正常（${canvasSize.w}×${canvasSize.h}）`);
  const voxText = await page.locator('#app').evaluate(() => document.querySelector('[class*="panel"]')?.textContent || '');
  assert(voxText.includes('2,065') || voxText.includes('206'), '编辑器统计显示旗舰实沙体素约 206 万');

  // 笔刷拖动（堆料）——DDA 修复后应真实增加体素
  const occupiedBefore = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.editor-panel .data-row strong')).map((n) => n.textContent || '');
    return Number((rows[1] || '0').replace(/,/g, ''));
  });
  const box = await page.locator('.editor-canvas').boundingBox();
  await page.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.5);
  await page.mouse.down();
  for (let i = 0; i < 10; i++) { await page.mouse.move(box.x + box.width * (0.42 + i * 0.012), box.y + box.height * 0.5 + Math.sin(i) * 14, { steps: 3 }); await sleep(40); }
  await page.mouse.up();
  await sleep(1200);
  const occupiedAfter = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.editor-panel .data-row strong')).map((n) => n.textContent || '');
    return Number((rows[1] || '0').replace(/,/g, ''));
  });
  assert(occupiedAfter > occupiedBefore, `笔刷雕刻真实修改体素（${occupiedBefore.toLocaleString()} → ${occupiedAfter.toLocaleString()}，+${occupiedAfter - occupiedBefore}）`);
  assert(errors.length === 0 || !errors.some((e) => e.includes('pageerror')), '笔刷拖动无页面异常');

  // 切换喷胶工具
  await page.click('.tool-btn:has-text("喷胶")');
  assert(await page.locator('.tool-btn.active').textContent().then((t) => t.includes('喷胶')), '喷胶工具可切换');

  // 示例 OBJ 导入入口（fetch 样例后弹出确认框；取消以避免替换内置作品数据）
  await page.click('button:has-text("示例 OBJ")');
  await page.waitForSelector('.modal-overlay', { timeout: 8000 });
  await sleep(1200); // 等待 fetch 样例 OBJ 完成
  const modalText = await page.locator('.modal-dialog').textContent();
  assert((modalText || '').includes('OBJ'), '示例 OBJ 导入确认弹窗出现');
  await page.click('.modal-dialog .modal-foot .btn-ghost:has-text("取消")');
  await page.waitForTimeout(300);

  // ---------- 风蚀推演 ----------
  await page.goto(BASE + '/#/erosion/builtin-castle', { waitUntil: 'networkidle' });
  await page.waitForSelector('#run-btn', { timeout: 30000 });
  await sleep(1500);
  await page.click('#run-btn');
  await page.waitForFunction(() => {
    const t = document.getElementById('erosion-progress-text')?.textContent || '';
    return t.includes('完成') || t.includes('失败');
  }, { timeout: 120000 });
  const progText = await page.locator('#erosion-progress-text').textContent();
  assert(progText.includes('完成'), `60 天推演在浏览器 Worker 中完成：${progText.slice(0, 120)}`);
  await page.waitForFunction(() => (document.getElementById('fs-occupied')?.textContent || '').includes('万'), { timeout: 15000 });
  const occupied = await page.locator('#fs-occupied').textContent();
  const oh = await page.locator('#fs-oh').textContent();
  const score = await page.locator('#fs-score').textContent();
  assert(/\d+\.\d+ 万/.test(occupied || ''), `周帧统计-实沙体素：${occupied}`);
  assert(/\d+\.\d+ m/.test(oh || ''), `周帧统计-最大悬挑：${oh}`);
  assert(/\d+/.test(score || ''), `周帧统计-稳定分：${score}`);
  const frameMax = await page.locator('.timeline-slider').getAttribute('max');
  assert(Number(frameMax) >= 8, `周帧时间轴帧数 ≥9（max=${frameMax}）`);
  const trendDrawn = await page.evaluate(() => {
    const cv = document.querySelector('canvas.chart-canvas') ;
    const canvases = Array.from(document.querySelectorAll('canvas.chart-canvas'));
    const t = canvases[1] || cv;
    if (!t) return 0;
    const ctx = t.getContext('2d');
    const d = ctx.getImageData(0, 0, t.width, t.height).data;
    let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) n++;
    return n;
  });
  assert(trendDrawn > 3000, `趋势图已绘制（像素 ${trendDrawn}）`);

  // 周帧播放
  await page.click('button:has-text("播放周外形")');
  await sleep(2600);
  await page.click('button:has-text("暂停")').catch(() => {});

  // 复现校验
  await page.click('#verify-btn');
  await page.waitForSelector('.verify-result.verify-ok, .verify-result.verify-bad', { timeout: 90000 });
  const verifyText = await page.locator('.verify-result').textContent();
  assert(verifyText.includes('复现成功'), `浏览器内复现校验通过：${(verifyText || '').slice(0, 80)}`);

  // 天气图表 hover（先滚动到图表可视区，避免页面下滚后坐标在视口外）
  const wcanvas = page.locator('#weather-chart');
  await wcanvas.scrollIntoViewIfNeeded();
  await sleep(300);
  const wb = await wcanvas.boundingBox();
  await page.mouse.move(wb.x + wb.width * 0.5, wb.y + wb.height * 0.5, { steps: 6 });
  await sleep(400);
  assert((await page.locator('#weather-hover-info').textContent())?.includes('第'), '天气图 hover 逐日数据可用');

  // ---------- 稳定性 ----------
  await page.goto(BASE + '/#/stability/builtin-castle', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => {
    const v = document.getElementById('m-oh')?.textContent || '';
    return /\d+\.\d+/.test(v);
  }, { timeout: 60000 });
  const moh = await page.locator('#m-oh').textContent();
  const mscore = await page.locator('#m-score').textContent();
  const level = await page.locator('#level-title').textContent();
  assert(/0\.[5-9]|1\./.test(moh || ''), `稳定性最大悬挑指标合理：${moh}m`);
  assert(Number(mscore) > 0, `稳定性评分已计算：${mscore}`);
  assert(level && level.length > 0, `风险等级横幅显示：${level}`);
  const riskRows = await page.locator('.risk-row').count();
  assert(riskRows >= 5, `风险清单渲染 ≥5 行（${riskRows}）`);
  // 定位按钮
  await page.locator('.risk-row button:has-text("定位")').first().click();
  await sleep(800);

  // CSV 导出
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.click('button:has-text("导出风险清单 CSV")'),
  ]);
  const dlPath = await download.path();
  const csv = await (await import('node:fs/promises')).readFile(dlPath, 'utf8');
  assert(csv.includes('悬挑') && csv.includes('处置建议'), '风险清单 CSV 导出内容正确');

  // ---------- 堆塑工序 ----------
  await page.goto(BASE + '/#/process/builtin-castle', { waitUntil: 'networkidle' });
  await page.waitForSelector('.layer-row', { timeout: 30000 });
  const layerRows = await page.locator('.layer-row').count();
  const removalRows = await page.locator('.removal-row').count();
  assert(layerRows >= 30, `分层表行数 ≥30（${layerRows}）`);
  assert(removalRows >= 900, `拆模顺序表全量行数 ≥900（${removalRows}）`);
  await page.click('button:has-text("播放堆筑")');
  await sleep(2000);
  const band = await page.locator('.band-label').textContent();
  assert((band || '').includes('堆筑'), `堆筑演示层带联动：${(band || '').slice(0, 60)}`);
  await page.click('button:has-text("暂停")').catch(() => {});
  await page.click('button:has-text("播放拆模")');
  await sleep(2000);
  const band2 = await page.locator('.band-label').textContent();
  assert((band2 || '').includes('拆模'), `拆模演示层带联动：${(band2 || '').slice(0, 60)}`);

  // ---------- 施工交底 ----------
  await page.goto(BASE + '/#/briefing/builtin-castle', { waitUntil: 'networkidle' });
  await page.waitForSelector('.briefing-doc', { timeout: 30000 });
  await sleep(3000); // 可能补算稳定性
  const docText = await page.locator('.briefing-doc').textContent();
  assert(docText.includes('施工交底书') && docText.includes('模板拆除顺序') && docText.includes('风蚀推演结论'), '交底书包含全部核心章节');
  assert(docText.includes('复现') || docText.includes('哈希'), '交底书包含风蚀可复现信息');
  // HTML 导出
  const [dl2] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.click('button:has-text("导出 HTML")'),
  ]);
  const htmlPath = await dl2.path();
  const html = await (await import('node:fs/promises')).readFile(htmlPath, 'utf8');
  assert(html.includes('<table') && html.includes('望海城堡'), '导出独立 HTML 交底书含表格与作品名');

  // ---------- 控制台错误汇总 ----------
  const realErrors = errors.filter((e) => !e.includes('favicon'));
  const realConsole = consoleErrors.filter((t) => !t.includes('favicon') && !t.includes('Failed to load resource') );
  if (realErrors.length) { console.log('\n页面异常:', realErrors); }
  if (realConsole.length) { console.log('\n控制台错误:', realConsole.slice(0, 10)); }
  assert(realErrors.length === 0, '无未捕获页面异常');
  assert(realConsole.length === 0, '无控制台 error 级别日志');

  console.log('\n========== BROWSER SMOKE RESULT:', errors.length === 0 ? 'ALL PASSED' : `${errors.length} FAILURES`, '==========');
} catch (e) {
  console.error('Browser smoke crashed:', e);
  errors.push(String(e && e.stack || e));
  process.exitCode = 1;
} finally {
  await browser.close();
  if (errors.length) process.exit(1);
}
