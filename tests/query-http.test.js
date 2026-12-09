import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildRelease, openRelease } from '../release/bundles.js';
import { Ledger } from '../workbench/ledger.js';
import { Studio } from '../workbench/service.js';
import { close, createWorkbench, listen } from '../workbench/http.js';

async function start(t) {
  const directory = await mkdtemp(join(tmpdir(), 'keyboard-query-http-'));
  const releasePath = join(directory, 'release');
  await buildRelease(releasePath);
  const release = await openRelease(releasePath);
  const ledger = await Ledger.open(join(directory, 'ledger.json'));
  const server = await createWorkbench(new Studio(ledger), release);
  const origin = await listen(server, 0);
  t.after(async () => {
    await close(server);
    await rm(directory, { recursive: true, force: true });
  });
  return { origin, ledger };
}

function post(origin, path, body) {
  return fetch(origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('/query 返回带分类与试按脚本的结果，并区分全局与本场景', async t => {
  const { origin } = await start(t);
  const response = await post(origin, '/api/profiles/studio/query', { scope: 'write', keyword: '保存' });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.version, 1);
  assert.equal(result.scope, 'write');
  assert.equal(result.sceneLabel, '撰写');
  assert.equal(result.pageSize, 80);
  assert.equal(result.rows.length, 1);
  const save = result.rows[0];
  assert.equal(save.id, 'save');
  assert.equal(save.actionLabel, '保存草稿');
  assert.equal(save.global, true);
  assert.equal(save.kind, 'immediate');
  assert.match(save.note, /立即触发/);
  assert.equal(save.script, '0 Control+KeyS\n575 wait');

  const layout = await post(origin, '/api/profiles/studio/query', { scope: 'layout', keyword: '预览版面' })
    .then(r => r.json());
  const layoutRow = layout.rows.find(row => row.id === 'layout');
  assert.equal(layoutRow.kind, 'waiting');
  assert.deepEqual(layoutRow.extensions.map(item => item.id), ['grid']);
  const notesInLayout = await post(origin, '/api/profiles/studio/query', { scope: 'layout', keyword: '查询笔记' })
    .then(r => r.json());
  const notesRow = notesInLayout.rows.find(row => row.id === 'notes');
  assert.equal(notesRow.kind, 'unusable');
});

test('/query 拒绝非具体场景和非法版本', async t => {
  const { origin } = await start(t);
  const badScope = await post(origin, '/api/profiles/studio/query', { scope: 'all', keyword: '' });
  assert.equal(badScope.status, 400);
  assert.equal((await badScope.json()).code, 'query-scope');
  const badVersion = await post(origin, '/api/profiles/studio/query', { scope: 'write', version: 0 });
  assert.equal(badVersion.status, 400);
  assert.equal((await badVersion.json()).code, 'base');
  const missing = await post(origin, '/api/profiles/missing/query', { scope: 'write' });
  assert.equal(missing.status, 404);
});

test('查询固定在请求的正式版本快照上；发布新版后旧版本结果与回放仍不变', async t => {
  const { origin, ledger } = await start(t);
  const path = '/api/profiles/studio';
  const v1Query = await post(origin, path + '/query', { scope: 'write', keyword: '插入标题', version: 1 })
    .then(r => r.json());
  assert.deepEqual(v1Query.rows[0].sequence[1], 'KeyT');

  const initial = await fetch(origin + path).then(r => r.json());
  const draft = structuredClone(initial.version.snapshot);
  draft.bindings.find(binding => binding.id === 'heading').sequence[1] = 'KeyY';
  const published = await post(origin, path + '/publish', { base: 1, draft, note: '查询版本契约测试' });
  assert.equal(published.status, 201);
  assert.equal((await published.json()).version.number, 2);

  const headQuery = await post(origin, path + '/query', { scope: 'write', keyword: '插入标题' }).then(r => r.json());
  assert.equal(headQuery.version, 2);
  assert.deepEqual(headQuery.rows[0].sequence[1], 'KeyY');
  const pinned = await post(origin, path + '/query', { scope: 'write', keyword: '插入标题', version: 1 })
    .then(r => r.json());
  assert.equal(pinned.version, 1);
  assert.deepEqual(pinned.rows[0].sequence[1], 'KeyT');

  // 用 v1 等待类绑定生成的脚本回放，应在 gap 到期时触发旧版动作。
  const trial = await post(origin, path + '/trial', {
    version: 1,
    scope: 'write',
    events: [
      { time: 0, type: 'key', stroke: 'Control+KeyK' },
      { time: 575, type: 'wait' },
    ],
  }).then(r => r.json());
  assert.equal(trial.version, 1);
  assert.equal(trial.outcomes[0].action, 'find-note');
  assert.equal(trial.outcomes[0].reason, 'timeout');
  assert.equal(ledger.get('studio').version.number, 2);
});
