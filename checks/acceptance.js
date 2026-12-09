import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRelease, openRelease } from '../release/bundles.js';
import { Ledger } from '../workbench/ledger.js';
import { Studio } from '../workbench/service.js';
import { close, createWorkbench, listen } from '../workbench/http.js';
import { inspectJourney, launchBrowser, verifyParity } from './browser.js';
import { verifyQuery } from './query-acceptance.js';

function get(origin, path) {
  return fetch(origin + path);
}

function post(origin, path, payload) {
  return fetch(origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function testPublication(origin, ledgerPath) {
  const path = '/api/profiles/studio';
  const initial = await get(origin, path).then(reply => reply.json());
  const oldProfile = initial.version.snapshot;
  const draft = structuredClone(oldProfile);
  draft.bindings.find(binding => binding.id === 'heading').sequence[1] = 'KeyY';
  const wrong = structuredClone(draft);
  wrong.bindings.find(binding => binding.id === 'open').sequence = ['Control+KeyS'];
  const blocking = await post(origin, path + '/publish', { base: 1, draft: wrong, note: '尝试重复组合' });
  assert.equal(blocking.status, 422);
  const next = await post(origin, path + '/publish', { base: 1, draft, note: '改用新的标题快捷键' });
  assert.equal(next.status, 201);
  assert.equal((await next.json()).version.number, 2);
  const stale = await post(origin, path + '/publish', { base: 1, draft, note: '从旧基线再次提交' });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'head-moved');

  const events = [{ time: 0, type: 'key', stroke: 'Control+KeyK' }, { time: 100, type: 'key', stroke: 'KeyY' }];
  const before = await post(origin, path + '/trial', { version: 1, scope: 'write', events }).then(reply => reply.json());
  const after = await post(origin, path + '/trial', { version: 2, scope: 'write', events }).then(reply => reply.json());
  assert.deepEqual(before.outcomes.map(outcome => outcome.type), ['action', 'unmatched']);
  assert.equal(before.outcomes[0].action, 'find-note');
  assert.equal(after.outcomes[0].action, 'insert-title');
  const archived = await get(origin, path + '/export?version=1').then(reply => reply.json());
  assert.deepEqual(archived.bindings, oldProfile.bindings);
  const restarted = await Ledger.open(ledgerPath);
  assert.deepEqual(restarted.get('studio').version.snapshot, draft);
  assert.equal(restarted.get('portable').version.number, 1);
  return { rejectedCollision: blocking.status, rejectedStale: stale.status, before: before.outcomes, after: after.outcomes };
}

function summarize(run) {
  const stages = ['initial', 'editor', 'trial'];
  return Object.fromEntries(stages.map(stage => [stage, {
    transfer: run[stage].jsBytes,
    scripts: run[stage].scripts,
    readyMs: Math.round(run[stage].mark),
    scriptMs: run[stage].scriptMs,
    layoutMs: run[stage].layoutMs,
    taskMs: run[stage].taskMs,
    layout: run[stage].layout,
  }]));
}

export async function verify() {
  const directory = await mkdtemp(join(tmpdir(), 'keyboard-studio-'));
  let server;
  let browser;
  try {
    const buildPath = join(directory, 'release');
    const ledgerPath = join(directory, 'ledger.json');
    await buildRelease(buildPath);
    const ledger = await Ledger.open(ledgerPath);
    const release = await openRelease(buildPath);
    server = await createWorkbench(new Studio(ledger), release);
    const origin = await listen(server, 0);
    browser = await launchBrowser();
    const full = await inspectJourney(browser, origin, 'full');
    const split = await inspectJourney(browser, origin, 'split');
    verifyParity(full, split);
    const publication = await testPublication(origin, ledgerPath);
    const query = await verifyQuery();
    console.log(JSON.stringify({
      chromium: browser.version(),
      full: summarize(full),
      split: summarize(split),
      publication,
      query,
    }, null, 2));
  } finally {
    if (browser) await browser.close();
    if (server?.listening) await close(server);
    await rm(directory, { recursive: true, force: true });
  }
}
