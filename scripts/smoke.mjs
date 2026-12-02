/**
 * 浏览器端到端冒烟（Playwright 驱动系统 Chrome，SwiftShader 软渲染 WebGL）。
 * 用法：node scripts/smoke.mjs   （需先 npm run preview）
 * 产出：scripts/shots/*.png 与控制台错误汇总；有 pageerror 则退出码 1。
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(root, 'scripts', 'shots');
mkdirSync(shotDir, { recursive: true });
const BASE = process.env.BASE || 'http://127.0.0.1:4173/';

const errors = [];
const consoleErrors = [];

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300));
});

const shot = (name, full = false) => page.screenshot({ path: resolve(shotDir, `${name}.png`), fullPage: full }).catch(() => {});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function gotoHash(hash) {
  await page.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
}

try {
  // 1. 作品库（首次播种 3 套作品 + 缩略图）
  await gotoHash('');
  await page.waitForSelector('.work-card', { timeout: 90000 });
  await wait(1500);
  const cardCount = await page.locator('.work-card').count();
  console.log(`[library] work cards = ${cardCount}`);
  await shot('01-library', true);

  // 2. 示例 OBJ 导入（Worker 体素化 + 建作品 + 跳编辑）
  await page.click('button:has-text("示例：海拱门")');
  await page.waitForURL(/#\/edit\//, { timeout: 60000 });
  await page.waitForSelector('.editor-layout canvas', { timeout: 30000 });
  await page.waitForSelector('.analysis-status', { timeout: 30000 });
  await wait(2500);
  await shot('02-obj-import-editor');
  console.log('[obj] sample import -> editor OK');

  // 3. 城堡编辑器（内置作品）
  await gotoHash('#/edit/builtin-castle');
  await page.waitForSelector('.editor-layout canvas', { timeout: 30000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('.analysis-status');
    return el && /完成/.test(el.textContent || '');
  }, { timeout: 60000 });
  await wait(1200);
  const segRows = await page.locator('.seg-row').count();
  console.log(`[editor] analysis seg rows = ${segRows}`);

  // 笔刷拖拽（默认堆沙工具）
  const canvas = page.locator('.editor-layout .viewer-host canvas');
  const box = await canvas.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.55);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(box.x + box.width * 0.5 + i * 12, box.y + box.height * 0.55 + Math.sin(i) * 10, { steps: 2 });
      await wait(30);
    }
    await page.mouse.up();
    await wait(1200);
  }
  await shot('03-editor-after-brush');
  // 保存
  await page.click('.side-panel .panel-actions .btn-primary:has-text("保存作品")');
  await page.waitForSelector('.toast-success', { timeout: 15000 });
  console.log('[editor] brush + save OK');

  // 4. 风蚀推演
  await gotoHash('#/sim/builtin-castle');
  await page.waitForSelector('.sim-config-card', { timeout: 20000 });
  await page.click('button:has-text("开始 60 天")');
  await page.waitForSelector('.week-tab', { timeout: 120000 });
  await page.waitForSelector('.result-hash-card code', { timeout: 10000 });
  await wait(1000);
  const weekTabs = await page.locator('.week-tab').count();
  const hashText = await page.locator('.result-hash-card code').first().textContent();
  console.log(`[sim] week tabs = ${weekTabs}; resultHash = ${hashText}`);
  await page.click('.week-tab:has-text("W3")');
  await wait(1200);
  await shot('04-sim-week3', false);
  await shot('04-sim-results', true);

  // 复现校验
  await page.click('button:has-text("复现校验")');
  await page.waitForSelector('.verify-ok, .verify-bad', { timeout: 180000 });
  const verifyOk = await page.locator('.verify-ok').count();
  const verifyText = await page.locator('.verify-card').textContent();
  console.log(`[sim] verify ok card = ${verifyOk}; ${(verifyText || '').replace(/\s+/g, ' ').slice(0, 160)}`);
  await shot('05-sim-verify', true);

  // 5. 稳定性
  await gotoHash('#/stability/builtin-castle');
  await page.waitForSelector('.risk-card', { timeout: 60000 });
  await wait(1500);
  const riskCards = await page.locator('.risk-card').count();
  const scoreText = await page.locator('.gauge-svg text').first().textContent();
  console.log(`[stability] risk cards = ${riskCards}; score = ${scoreText}`);
  await shot('06-stability', true);

  // 6. 工序
  await gotoHash('#/process/builtin-castle');
  await page.waitForSelector('.timeline-item', { timeout: 60000 });
  const steps = await page.locator('.timeline-item').count();
  await page.click('.tab-btn:has-text("拆模顺序")');
  await page.waitForSelector('.removal-row', { timeout: 10000 });
  const removal = await page.locator('.removal-row').count();
  console.log(`[process] timeline steps = ${steps}; removal rows = ${removal}`);
  await shot('07-process-removal', true);

  // 7. 交底
  await gotoHash('#/briefing/builtin-castle');
  await page.waitForSelector('.briefing-doc .doc-table', { timeout: 60000 });
  await wait(1000);
  const docTables = await page.locator('.briefing-doc .doc-table').count();
  console.log(`[briefing] doc tables = ${docTables}`);
  await shot('08-briefing', true);

  console.log('\n==== SMOKE SUMMARY ====');
  console.log(`pageerrors: ${errors.length}`);
  errors.forEach((e) => console.log('  PAGEERROR', e));
  const meaningfulConsole = consoleErrors.filter((e) => !/swiftshader|SwiftShader|GPU|WebGL|GL | ANGLE|dxgi|font|Failed to load resource.*(favicon|worker)/i.test(e));
  console.log(`console errors (filtered): ${meaningfulConsole.length}`);
  meaningfulConsole.slice(0, 20).forEach((e) => console.log('  CONSOLE', e));
  if (errors.length > 0) process.exitCode = 1;
  console.log('screenshots -> scripts/shots/');
} catch (e) {
  console.error('SMOKE FAILED:', e);
  await shot('error', true);
  process.exitCode = 1;
} finally {
  await browser.close();
}
