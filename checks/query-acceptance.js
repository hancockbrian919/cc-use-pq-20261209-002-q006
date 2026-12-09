import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRelease, openRelease } from '../release/bundles.js';
import { Ledger } from '../workbench/ledger.js';
import { Studio } from '../workbench/service.js';
import { close, createWorkbench, listen } from '../workbench/http.js';
import { launchBrowser } from './browser.js';
import { writeLoadLedger } from './load-fixture.js';

const KIB = 1024;
export const SCRIPT_BUDGET = 12 * KIB;
export const ROW_CAP = 80;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(condition, { timeout = 15000, interval = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await condition();
    if (value) return value;
    await sleep(interval);
  }
  throw new Error('等待超时：' + label);
}

async function openColdQueryPage(browser, origin, profileId, delivery = 'split') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await page.goto(origin + '/?delivery=' + delivery + '&profile=' + profileId, { waitUntil: 'load' });
  await page.waitForSelector('#action-query[data-query-ready="true"]', { timeout: 20000 });
  return { context, page, cdp, faults };
}

async function scriptSample(page, cdp) {
  const scripts = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => entry.name.endsWith('.js') && entry.name.includes('/bundles/'))
    .map(entry => ({
      path: new URL(entry.name).pathname,
      transfer: entry.transferSize,
      decoded: entry.decodedBodySize,
      encoded: entry.encodedBodySize,
    })));
  const mark = await page.evaluate(() =>
    performance.getEntriesByName('workbench:query:ready').at(-1)?.startTime ?? null);
  const { metrics } = await cdp.send('Performance.getMetrics');
  const metric = name => Math.round((metrics.find(item => item.name === name)?.value ?? 0) * 1000);
  return {
    scripts,
    transferBytes: scripts.reduce((sum, script) => sum + script.transfer, 0),
    decodedBytes: scripts.reduce((sum, script) => sum + script.decoded, 0),
    queryReadyMs: mark === null ? null : Math.round(mark),
    scriptMs: metric('ScriptDuration'),
    layoutMs: metric('LayoutDuration'),
    taskMs: metric('TaskDuration'),
  };
}

function rowLocator(page, bindingId) {
  return page.locator('tr', { has: page.locator('[data-launch="' + bindingId + '"]') });
}

async function assertRowVerdict(page, bindingId, kindText, scopeText) {
  const row = rowLocator(page, bindingId);
  await row.waitFor({ timeout: 10000 });
  const text = await row.textContent();
  assert.ok(text.includes(kindText), bindingId + ' 应显示「' + kindText + '」，实际：' + text.slice(0, 200));
  if (scopeText) assert.ok(text.includes(scopeText), bindingId + ' 应显示范围「' + scopeText + '」');
}

// 单次负载档的完整体验：冷启动预算、同名区分、三类判定、分页上限、单独试按与返回恢复。
async function runLoadJourney(browser, origin, spec) {
  const session = await openColdQueryPage(browser, origin, spec.id);
  const { page, faults } = session;
  const result = { id: spec.id, count: spec.count };
  try {
    const cold = await scriptSample(page, session.cdp);
    result.cold = cold;
    assert.deepEqual(cold.scripts.map(s => s.path), ['/bundles/split/entry.js'],
      '查询就绪前应只加载入口脚本（查询逻辑随正式页入口下发）');
    assert.ok(cold.transferBytes <= SCRIPT_BUDGET,
      spec.id + ' 查询就绪脚本传输 ' + cold.transferBytes + ' B 超过 12 KiB');
    assert.ok((await page.locator('#query-detail-table tbody tr').count()) <= ROW_CAP);
    assert.equal(await page.locator('#query-detail-table tbody tr').count(), ROW_CAP,
      '空关键词首屏在 ' + spec.count + ' 档应正好一页 80 行');

    // 小集合：同一动作名「预览版面」下的全局/本场景/其他场景绑定与三类判定。
    await page.getByLabel('动作名称查询').fill('预览版面');
    await page.waitForFunction(() => document.querySelector('#query-status')?.textContent.includes('匹配7'));
    assert.equal(await page.locator('#query-detail-table tbody tr').count(), 7);
    await assertRowVerdict(page, 'qv-preview-all', '立即触发', '全局·全部场景');
    await assertRowVerdict(page, 'qv-preview-w', '立即触发', '本场景·撰写');
    await assertRowVerdict(page, 'qv-preview-l', '当前场景不可用', '其他场景·排版');
    await assertRowVerdict(page, 'qv-preview-p', '当前场景不可用', '其他场景·演示');

    // 等待类判定与说明。
    await page.getByLabel('动作名称查询').fill('查询笔记');
    await page.waitForFunction(() => document.querySelector('#query-status')?.textContent.includes('匹配'));
    await assertRowVerdict(page, 'qv-w-short', '需要等待');
    const waitNote = await rowLocator(page, 'qv-w-short').locator('.verdict-note').textContent();
    assert.match(waitNote, /500 毫秒/);
    assert.match(waitNote, /qv-w-mid|插入标题/);
    await assertRowVerdict(page, 'qv-g-short', '需要等待', '全局·全部场景');
    await assertRowVerdict(page, 'qv-l-short', '当前场景不可用');

    // 同一动作名的每条绑定都能单独试按：先试当前场景可用的 F5 行，回放应触发同一动作。
    await page.getByLabel('动作名称查询').fill('预览版面');
    await page.waitForSelector('[data-launch="qv-preview-w"]');
    await rowLocator(page, 'qv-preview-w').locator('[data-launch]').click();
    await page.waitForSelector('.query-trial-context[data-query-trial="qv-preview-w"]');
    assert.match(await page.locator('.query-trial-context').textContent(), /正式版 v1/);
    assert.equal(await page.getByLabel('试按来源').inputValue(), '1');
    assert.equal(await page.getByLabel('起始场景').inputValue(), 'write');
    await page.waitForFunction(() => document.querySelector('#trial-result')?.textContent.includes('预览版面'));
    result.immediateTrial = { source: await page.getByLabel('试按来源').inputValue(), scope: await page.getByLabel('起始场景').inputValue() };
    await page.getByRole('button', { name: /返回查询结果/ }).click();
    await page.waitForSelector('#action-query[data-query-ready="true"]');
    assert.equal(await page.getByLabel('动作名称查询').inputValue(), '预览版面');

    // 再试当前场景用不了的 F6 行：固定使用查到时的撰写场景，回放应诚实显示无匹配。
    await rowLocator(page, 'qv-preview-p').locator('[data-launch]').click();
    await page.waitForSelector('.query-trial-context[data-query-trial="qv-preview-p"]');
    assert.equal(await page.getByLabel('起始场景').inputValue(), 'write');
    await page.waitForFunction(() => document.querySelector('#trial-result')?.textContent.includes('无匹配'));
    await page.getByRole('button', { name: /返回查询结果/ }).click();
    await page.waitForSelector('#action-query[data-query-ready="true"]');

    // 大集合：常见同名关键词 251/551 项，明细表每页至多 80 行，翻页完整查阅。
    const expectedMatches = spec.count === 300 ? 251 : 551;
    const t0 = Date.now();
    await page.getByLabel('动作名称查询').fill('保存草稿');
    await page.waitForFunction(total => document.querySelector('.pager-info')?.textContent.includes('共' + total + '项'), expectedMatches);
    result.searchMs = Date.now() - t0;
    const table = page.locator('#query-detail-table');
    assert.equal(await table.locator('tbody tr').count(), ROW_CAP);
    await page.locator('[data-page="page:2"]').click();
    await page.waitForFunction(() => document.querySelector('.pager-info')?.textContent.includes('第2/'));
    assert.equal(await table.locator('tbody tr').count(), ROW_CAP);
    result.page2FirstId = await table.locator('tbody tr').first().locator('[data-launch]').getAttribute('data-launch');

    // 从第二页的某条绑定直接进入回放，再返回，位置（关键词/场景/页码）必须保留。
    await table.locator('tbody tr').first().locator('[data-launch]').click();
    await page.waitForSelector('.query-trial-context');
    assert.equal(await page.getByLabel('试按来源').inputValue(), '1');
    assert.equal(await page.getByLabel('起始场景').inputValue(), 'write');
    await page.waitForSelector('#trial-result table');
    result.page2TrialReady = true;
    await page.getByRole('button', { name: /返回查询结果/ }).click();
    await page.waitForSelector('#action-query[data-query-ready="true"]');
    assert.equal(await page.getByLabel('动作名称查询').inputValue(), '保存草稿');
    assert.equal(await page.getByLabel('当前场景').inputValue(), 'write');
    await page.waitForFunction(() => document.querySelector('.pager-info')?.textContent.includes('第2/'));
    assert.equal(await page.locator('#query-detail-table tbody tr').count(), ROW_CAP);
    result.restoredPage2FirstId = await page.locator('#query-detail-table tbody tr').first()
      .locator('[data-launch]').getAttribute('data-launch');
    assert.equal(result.restoredPage2FirstId, result.page2FirstId);

    // 展开未匹配动作名的折叠区，其明细表同样至多 80 行且可单独试按。
    await page.locator('#query-unmatched summary').click();
    await page.waitForSelector('#query-unmatched-table tbody tr');
    const unmatchedRows = await page.locator('#query-unmatched-table tbody tr').count();
    assert.ok(unmatchedRows > 0 && unmatchedRows <= ROW_CAP);
    result.unmatchedRows = unmatchedRows;

    const endSample = await scriptSample(page, session.cdp);
    result.endMetrics = { scriptMs: endSample.scriptMs, layoutMs: endSample.layoutMs, taskMs: endSample.taskMs };
    assert.deepEqual(faults, []);
    return result;
  } finally {
    await session.context.close();
  }
}

// 切换场景/关键词时，被延迟的旧响应晚到也不能替换当前所见（请求序号守卫）。
async function runStaleRace(browser, origin) {
  const session = await openColdQueryPage(browser, origin, 'load-600');
  const { page, faults } = session;
  let oldRequestSeen = false;
  let releaseOld;
  const oldGate = new Promise(resolve => { releaseOld = resolve; });
  await page.route('**/api/profiles/load-600/query', async route => {
    let body = null;
    try { body = route.request().postDataJSON(); } catch { /* 非 JSON */ }
    if (body && body.keyword === '保存草稿' && body.scope === 'write') {
      oldRequestSeen = true;
      await oldGate; // 把旧查询 A 挂到我们放行之后
      await route.continue();
    } else {
      await route.continue();
    }
  });
  try {
    await page.getByLabel('动作名称查询').fill('保存草稿');
    await waitFor(() => oldRequestSeen, { label: '旧查询被路由挂起' });
    // 旧结果 A 仍在途时切换场景，新查询 B 立即放行并上屏。
    await page.getByLabel('当前场景').selectOption('layout');
    await page.waitForFunction(() => document.querySelector('#query-status')?.textContent.includes('排版'));
    const statusBefore = await page.locator('#query-status').textContent();
    assert.equal(await page.getByLabel('当前场景').inputValue(), 'layout');
    // 此时让旧的撰写查询晚到。
    releaseOld();
    await sleep(900);
    const statusAfter = await page.locator('#query-status').textContent();
    assert.equal(statusAfter, statusBefore, '晚到的旧结果替换了当前场景结果');
    assert.equal(await page.getByLabel('当前场景').inputValue(), 'layout');
    assert.equal(await page.locator('[role="alert"]').count(), 0);
    assert.deepEqual(faults, []);
    return { guarded: true, statusAfter };
  } finally {
    releaseOld?.();
    await page.unroute('**/api/profiles/load-600/query').catch(() => {});
    await session.context.close();
  }
}

// 查询期间发布新版：原结果仍可进入试按并返回原位；用户可主动切换新版并看到新绑定。
// 使用 300 档档案：它未触及 600 项硬上限，发布时可以新增绑定来验证新版内容。
async function runPublishRace(browser, origin, profileId = 'load-300') {
  const session = await openColdQueryPage(browser, origin, profileId);
  const { page, faults } = session;
  try {
    await page.getByLabel('动作名称查询').fill('预览版面');
    await page.waitForSelector('[data-launch="qv-preview-w"]');
    const beforeStatus = await page.locator('#query-status').textContent();
    assert.match(beforeStatus, /v1/);

    const record = await fetch(origin + '/api/profiles/' + profileId).then(response => response.json());
    const draft = structuredClone(record.version.snapshot);
    draft.bindings.push({ id: 'late-published-001', action: 'toggle-grid', scope: 'layout', sequence: ['Meta+KeyM'] });
    const publish = await fetch(origin + '/api/profiles/' + profileId + '/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base: 1, draft, note: '查找期间有人发布新版' }),
    });
    assert.equal(publish.status, 201);
    assert.equal((await publish.json()).version.number, 2);

    await page.waitForSelector('#query-view-new', { timeout: 12000 });
    const banner = await page.locator('.query-new-version').textContent();
    assert.match(banner, /v2/);
    // 原 v1 结果完好，仍可单独试按，且回放固定 v1 + 撰写场景。
    assert.equal(await page.locator('[data-launch="qv-preview-w"]').count(), 1);
    assert.match(await page.locator('#query-status').textContent(), /v1/);
    await page.locator('[data-launch="qv-preview-w"]').click();
    await page.waitForSelector('.query-trial-context[data-query-trial="qv-preview-w"]');
    const contextNote = await page.locator('.query-trial-context').textContent();
    assert.match(contextNote, /v1/);
    assert.match(contextNote, /撰写/);
    assert.equal(await page.getByLabel('试按来源').inputValue(), '1');
    assert.equal(await page.getByLabel('起始场景').inputValue(), 'write');
    await page.waitForFunction(() => document.querySelector('#trial-result')?.textContent.includes('预览版面'));
    await page.getByRole('button', { name: /返回查询结果/ }).click();
    await page.waitForSelector('#action-query[data-query-ready="true"]');
    assert.equal(await page.getByLabel('动作名称查询').inputValue(), '预览版面');
    assert.match(await page.locator('#query-status').textContent(), /v1/);
    assert.equal(await page.locator('#query-view-new').count(), 1);

    // 主动切换到新版。
    await page.locator('#query-view-new').click();
    await page.waitForFunction(() => document.querySelector('#query-status')?.textContent.includes('v2 ·'));
    assert.equal(await page.locator('#query-view-new').count(), 0);

    // 新版里刚发布的绑定可按动作名查到；切到它的生效场景后判定为立即触发。
    await page.getByLabel('动作名称查询').fill('切换参考线');
    await page.waitForSelector('[data-launch="late-published-001"]', { timeout: 10000 });
    await page.getByLabel('当前场景').selectOption('layout');
    const newRow = rowLocator(page, 'late-published-001');
    await newRow.waitFor({ timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('#query-status')?.textContent.includes('排版'));
    const newRowText = await newRow.textContent();
    assert.ok(newRowText.includes('立即触发'), '新绑定在排版场景应立即触发：' + newRowText.slice(0, 200));
    assert.ok(newRowText.includes('本场景·排版'));
    assert.deepEqual(faults, []);
    return { oldTrialVersion: 1, oldScene: 'write', returnedToKeyword: '预览版面', switchedTo: 2, newBindingVisible: true };
  } finally {
    await session.context.close();
  }
}

// full 整包交付下同一查询业务结果一致（脚本体积不做 12KiB 限制，整包本就更大）。
async function runFullParity(browser, origin) {
  const session = await openColdQueryPage(browser, origin, 'load-600', 'full');
  const { page, faults } = session;
  try {
    const cold = await scriptSample(page, session.cdp);
    assert.equal(cold.scripts.length, 1);
    await page.getByLabel('动作名称查询').fill('预览版面');
    await page.waitForSelector('[data-launch="qv-preview-w"]');
    await assertRowVerdict(page, 'qv-preview-w', '立即触发', '本场景·撰写');
    await assertRowVerdict(page, 'qv-preview-l', '当前场景不可用', '其他场景·排版');
    await page.locator('[data-launch="qv-preview-w"]').click();
    await page.waitForFunction(() => document.querySelector('#trial-result')?.textContent.includes('预览版面'));
    assert.deepEqual(faults, []);
    return { scripts: cold.scripts.map(s => ({ path: s.path, transfer: s.transfer })), parity: true };
  } finally {
    await session.context.close();
  }
}

export async function verifyQuery() {
  const directory = await mkdtemp(join(tmpdir(), 'keyboard-query-accept-'));
  let server;
  let browser;
  try {
    const buildPath = join(directory, 'release');
    const ledgerPath = join(directory, 'ledger.json');
    await buildRelease(buildPath);
    await writeLoadLedger(ledgerPath);
    const ledger = await Ledger.open(ledgerPath);
    const release = await openRelease(buildPath);
    server = await createWorkbench(new Studio(ledger), release);
    const origin = await listen(server, 0);
    browser = await launchBrowser();

    const loads = {};
    for (const spec of [{ id: 'load-300', count: 300 }, { id: 'load-600', count: 600 }]) {
      loads[String(spec.count)] = await runLoadJourney(browser, origin, spec);
    }
    const stale = await runStaleRace(browser, origin);
    const publishRace = await runPublishRace(browser, origin);
    const fullParity = await runFullParity(browser, origin);

    const budgetGate = Object.fromEntries(Object.entries(loads).map(([key, value]) =>
      [key, { transferBytes: value.cold.transferBytes, limit: SCRIPT_BUDGET, pass: value.cold.transferBytes <= SCRIPT_BUDGET }]));
    const report = {
      chromium: browser.version(),
      budgetGate,
      rowCap: ROW_CAP,
      loads,
      stale,
      publishRace,
      fullParity,
    };
    assert.ok(Object.values(budgetGate).every(gate => gate.pass), '12 KiB 脚本预算未通过');
    return report;
  } finally {
    if (browser) await browser.close();
    if (server?.listening) await close(server);
    await rm(directory, { recursive: true, force: true });
  }
}
