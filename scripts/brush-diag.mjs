/* 笔刷交互专项诊断：验证浏览器内拖拽确实修改体素 / 胶层数据 */
import { chromium } from 'playwright';

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const countField = () => page.evaluate(() => {
  const s = window.__sandStudio.app.sessions.get('builtin-castle');
  let n = 0, g = 0;
  for (let i = 0; i < s.field.occ.length; i++) {
    if (s.field.occ[i] === 1) n++;
    if (s.field.glue[i] > 40) g++;
  }
  return { solid: n, glue: g, dirty: s.dirty };
});

await page.goto('http://127.0.0.1:4174/#/edit/builtin-castle', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => {
  const el = document.querySelector('.analysis-status');
  return el && /完成/.test(el.textContent || '');
}, { timeout: 120000 });
await wait(2500);
const before = await countField();
console.log('BEFORE', JSON.stringify(before));

const box = await page.locator('.editor-layout .viewer-host canvas').boundingBox();
console.log('canvas box', JSON.stringify(box));

// 堆沙笔刷拖拽（在视口中央区域画一个小圈）
await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.52);
await page.mouse.down();
for (let i = 1; i <= 12; i++) {
  await page.mouse.move(box.x + box.width * 0.5 + Math.cos(i / 2) * 40, box.y + box.height * 0.52 + Math.sin(i / 2) * 30, { steps: 2 });
  await wait(25);
}
await page.mouse.up();
await wait(1000);
const afterAdd = await countField();
console.log('AFTER ADD', JSON.stringify(afterAdd), 'delta solid =', afterAdd.solid - before.solid);

// 切换喷胶笔刷再拖
await page.click('.tool-btn:has-text("喷胶刷选")');
await wait(400);
await page.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.45);
await page.mouse.down();
for (let i = 1; i <= 10; i++) {
  await page.mouse.move(box.x + box.width * 0.42 + i * 8, box.y + box.height * 0.45 + Math.sin(i) * 14, { steps: 2 });
  await wait(25);
}
await page.mouse.up();
await wait(1000);
const afterGlue = await countField();
console.log('AFTER GLUE', JSON.stringify(afterGlue), 'delta glue =', afterGlue.glue - afterAdd.glue);

await page.screenshot({ path: 'scripts/shots/brush-diag.png' });
console.log('pageerrors:', errors.length, errors);
await browser.close();
