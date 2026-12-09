import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const defaultExecutable = '/ms-playwright/chromium-1194/chrome-linux/chrome';

export function launchBrowser() {
  return chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE ?? defaultExecutable,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
}

async function viewReady(page, view) {
  await page.waitForFunction(
      name => document.querySelector('#view [role=alert]') ||
      (document.querySelector('#view')?.dataset.view === name && document.querySelector('#status').textContent === ''),
    view,
  );
  assert.equal(await page.locator('#view [role=alert]').count(), 0, await page.locator('#view').innerText());
}

async function browserSample(page, cdp, view) {
  const client = await page.evaluate(name => {
    const view = document.querySelector('#view');
    const bounds = view.getBoundingClientRect();
    return {
      resources: performance.getEntriesByType('resource').map(entry => ({
        path: new URL(entry.name).pathname,
        transfer: entry.transferSize,
        decoded: entry.decodedBodySize,
      })),
      mark: performance.getEntriesByName('workbench:' + name + ':ready').at(-1)?.startTime,
      layout: { width: bounds.width, height: bounds.height, view: view.dataset.view },
    };
  }, view);
  const { metrics } = await cdp.send('Performance.getMetrics');
  const duration = name => Math.round((metrics.find(metric => metric.name === name)?.value ?? 0) * 1000);
  const scripts = client.resources.filter(entry => entry.path.endsWith('.js') && entry.path.startsWith('/bundles/'));
  return {
    ...client,
    scripts,
    jsBytes: scripts.reduce((sum, script) => sum + script.transfer, 0),
    scriptMs: duration('ScriptDuration'),
    layoutMs: duration('LayoutDuration'),
    taskMs: duration('TaskDuration'),
  };
}

export async function inspectJourney(browser, origin, delivery, width = 1200) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    const page = await context.newPage();
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

    await page.goto(origin + '/?delivery=' + delivery);
    await viewReady(page, 'overview');
    const initial = await browserSample(page, cdp, 'overview');
    const overview = await page.locator('#full-config-table').textContent();
    await page.getByRole('button', { name: '编辑绑定' }).click();
    await viewReady(page, 'editor');
    const editor = await browserSample(page, cdp, 'editor');

    const sequence = page.getByLabel('序列 heading', { exact: true });
    await sequence.fill('Control+KeyK KeyY');
    await page.getByRole('button', { name: '校验变更' }).click();
    await page.getByText('0 项新增 · 1 项修改 · 0 项删除').waitFor();
    const preview = await page.locator('#review-result').innerText();
    await page.getByRole('button', { name: '试按当前草稿' }).click();
    await viewReady(page, 'trial');
    const trial = await browserSample(page, cdp, 'trial');

    await page.getByRole('textbox', { name: '试按序列' }).fill('0 Control+KeyK\n120 KeyY');
    await page.getByRole('button', { name: '回放试按' }).click();
    await page.locator('#trial-result').getByText('插入标题').waitFor();
    const result = await page.locator('#trial-result').innerText();
    assert.deepEqual(faults, []);
    return { initial, editor, trial, business: { overview, preview, result } };
  } finally {
    await context.close();
  }
}

function newlyLoaded(earlier, current) {
  const earlierPaths = new Set(earlier.scripts.map(script => script.path));
  return current.scripts.filter(script => !earlierPaths.has(script.path)).map(script => script.path);
}

export const INITIAL_SCRIPT_BUDGET = 12 * 1024;

export function verifyParity(full, split) {
  assert.deepEqual(full.business, split.business);
  assert.equal(full.initial.layout.width, split.initial.layout.width);
  assert.equal(full.initial.layout.height, split.initial.layout.height);
  assert.equal(full.initial.scripts.length, 1);
  assert.equal(split.initial.scripts.length, 1);
  assert.ok(split.initial.jsBytes > 0 && split.initial.jsBytes <= INITIAL_SCRIPT_BUDGET,
    '按需入口在正式配置可查询时传输 ' + split.initial.jsBytes + ' 字节，超过 12 KiB');
  assert.ok(split.initial.jsBytes < full.initial.jsBytes, '按需首屏脚本应小于整包版本');
  assert.deepEqual(newlyLoaded(full.initial, full.trial), []);
  assert.ok(newlyLoaded(split.initial, split.editor).some(path => path.includes('/editor-')));
  assert.ok(newlyLoaded(split.editor, split.trial).some(path => path.includes('/trial-view-')));
  assert.ok(!split.editor.scripts.some(script => script.path.includes('/trial-view-')));
  for (const stage of [full.initial, full.editor, full.trial, split.initial, split.editor, split.trial]) {
    assert.ok(Number.isFinite(stage.mark) && stage.mark > 0);
    assert.ok(stage.layout.height > 0);
  }
}
