// 聚焦诊断：编辑器笔刷是否真的改动体素统计；天气图 hover 是否更新提示。
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5191';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await chromium.launch({
  headless: true, executablePath: CHROME,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
page.on('pageerror', (e) => console.log('PAGEERROR:', e.message));

await page.goto(BASE + '/#/edit/builtin-castle', { waitUntil: 'networkidle' });
await page.waitForSelector('.editor-canvas');
await page.waitForSelector('#vp-loading', { state: 'detached', timeout: 60000 }).catch(() => {});
await page.waitForTimeout(3500);

const statBefore = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.editor-panel .data-row strong')).map((n) => n.textContent);
  return rows;
});
console.log('stats before:', statBefore);

const box = await page.locator('.editor-canvas').boundingBox();
console.log('canvas box:', JSON.stringify(box));
// 在画布中心区域做一次明显的堆料拖动
const cx = box.x + box.width * 0.5;
const cy = box.y + box.height * 0.5;
await page.mouse.move(cx - 60, cy, { steps: 5 });
await page.mouse.down();
for (let i = 0; i < 12; i++) {
  await page.mouse.move(cx - 60 + i * 12, cy + Math.sin(i) * 10, { steps: 3 });
  await page.waitForTimeout(40);
}
await page.mouse.up();
await page.waitForTimeout(1200);

const statAfter = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.editor-panel .data-row strong')).map((n) => n.textContent);
  const coord = document.querySelector('.status-coord')?.textContent;
  return { rows, coord };
});
console.log('stats after:', JSON.stringify(statAfter));

// 直接在页面里探测 DDA 拾取是否命中（通过画布中心事件后的坐标栏）
await page.mouse.move(cx, cy, { steps: 5 });
await page.waitForTimeout(300);
const hoverCoord = await page.locator('.status-coord').textContent();
console.log('hover coord:', hoverCoord);

// 天气图 hover
await page.goto(BASE + '/#/erosion/builtin-castle', { waitUntil: 'networkidle' });
await page.waitForSelector('#weather-chart');
await page.waitForTimeout(1500);
const wb = await page.locator('#weather-chart').boundingBox();
console.log('weather canvas box:', JSON.stringify(wb));
await page.mouse.move(wb.x + wb.width * 0.5, wb.y + wb.height * 0.5, { steps: 8 });
await page.waitForTimeout(500);
const tip = await page.locator('#weather-hover-info').textContent();
console.log('weather hover tip:', tip);

// 再试多个 x 位置
for (const frac of [0.2, 0.8]) {
  await page.mouse.move(wb.x + wb.width * frac, wb.y + wb.height * 0.5, { steps: 4 });
  await page.waitForTimeout(200);
  console.log(`hover frac ${frac}:`, await page.locator('#weather-hover-info').textContent());
}

await browser.close();
