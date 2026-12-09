import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildRelease, openRelease } from '../release/bundles.js';
import { Ledger } from '../workbench/ledger.js';
import { Studio } from '../workbench/service.js';
import { close, createWorkbench, listen } from '../workbench/http.js';

async function start(t) {
  const directory = await mkdtemp(join(tmpdir(), 'keyboard-http-'));
  const releasePath = join(directory, 'release');
  const manifest = await buildRelease(releasePath);
  const release = await openRelease(releasePath);
  const ledger = await Ledger.open(join(directory, 'ledger.json'));
  const unexpected = [];
  const server = await createWorkbench(new Studio(ledger), release, { error: error => unexpected.push(error) });
  const origin = await listen(server, 0);
  t.after(async () => {
    await close(server);
    await rm(directory, { recursive: true, force: true });
    assert.deepEqual(unexpected, []);
  });
  return { origin, manifest, releasePath };
}

function requestJson(origin, path, body) {
  return fetch(origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('正式档案、历史与导出在同一 HTTP 版本契约下可读', async t => {
  const { origin } = await start(t);
  const index = await fetch(origin + '/api/profiles');
  assert.equal(index.headers.get('cache-control'), 'no-store');
  const profiles = await index.json();
  assert.deepEqual(profiles.map(item => item.id), ['studio', 'portable']);
  const base = origin + '/api/profiles/studio';
  const record = await fetch(base + '?version=1').then(response => response.json());
  assert.equal(record.version.number, 1);
  const history = await fetch(base + '/history').then(response => response.json());
  assert.deepEqual(history.map(item => item.number), [1]);
  const file = await fetch(base + '/export?version=1');
  assert.equal(file.headers.get('content-disposition'), 'attachment; filename="studio-v1.json"');
  assert.deepEqual((await file.json()).bindings, record.version.snapshot.bindings);
});

test('只返回构建清单中的资源，入口与按需资源具有不同刷新策略', async t => {
  const { origin, manifest } = await start(t);
  const html = await fetch(origin).then(response => response.text());
  assert.match(html, /\/bundles\/split\/entry\.js/);
  const fullHtml = await fetch(origin + '/?delivery=full').then(response => response.text());
  assert.match(fullHtml, /\/bundles\/full\/entry\.js/);
  const editor = manifest.bundles.split.find(asset => asset.module === 'editor.js');
  const url = origin + '/bundles/split/' + editor.file;
  const optional = await fetch(url, { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(optional.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(optional.headers.get('etag'), '"' + editor.sha256 + '"');
  assert.equal(optional.headers.get('content-encoding'), null);
  assert.equal(Number(optional.headers.get('content-length')), editor.bytes);
  assert.equal((await optional.arrayBuffer()).byteLength, editor.bytes);
  const gzipped = await fetch(url, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gzipped.headers.get('content-encoding'), 'gzip');
  assert.equal(gzipped.headers.get('vary'), 'Accept-Encoding');
  const decoded = await gzipped.arrayBuffer();
  assert.equal(decoded.byteLength, editor.bytes);
  const reusable = await fetch(url, { headers: { 'If-None-Match': optional.headers.get('etag') } });
  assert.equal(reusable.status, 304);
  assert.equal(await reusable.text(), '');
  const entry = await fetch(origin + '/bundles/split/entry.js', { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(entry.headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(origin + '/bundles/full/' + editor.file)).status, 404);
});

test('HTTP 可以校验、发布、重读及试按同一个草稿变化', async t => {
  const { origin } = await start(t);
  const path = '/api/profiles/studio';
  const initial = await fetch(origin + path).then(response => response.json());
  const draft = structuredClone(initial.version.snapshot);
  draft.bindings.find(binding => binding.id === 'grid').sequence[1] = 'KeyN';
  const request = { base: 1, draft, note: '变更排版操作' };
  const preview = await requestJson(origin, path + '/preview', request);
  assert.equal(preview.status, 200);
  assert.deepEqual((await preview.json()).changes.changed, [{ id: 'grid', fields: ['sequence'] }]);
  const run = {
    version: 1,
    draft,
    scope: 'layout',
    events: [{ type: 'key', stroke: 'Control+KeyK', time: 0 }, { type: 'key', stroke: 'KeyN', time: 100 }],
  };
  const scratch = await requestJson(origin, path + '/trial', run).then(response => response.json());
  assert.equal(scratch.source, 'draft');
  assert.equal(scratch.outcomes[0].action, 'toggle-grid');
  const commit = await requestJson(origin, path + '/publish', request);
  assert.equal(commit.status, 201);
  assert.equal((await commit.json()).version.number, 2);
  const { draft: local, ...publishedInput } = run;
  const official = await requestJson(origin, path + '/trial', { ...publishedInput, version: 2 });
  const accepted = await official.json();
  assert.deepEqual(accepted.outcomes, scratch.outcomes);
  assert.equal(accepted.source, 'published');
  const original = await requestJson(origin, path + '/trial', publishedInput).then(response => response.json());
  assert.notDeepEqual(original.outcomes, scratch.outcomes);
  assert.equal(local.bindings.find(binding => binding.id === 'grid').sequence[1], 'KeyN');
});

test('无效请求获得可用的状态码和错误对象', async t => {
  const { origin } = await start(t);
  const path = '/api/profiles/studio';
  const method = await fetch(origin + path + '/publish');
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'POST');
  assert.equal((await method.json()).code, 'method');
  const wrongType = await fetch(origin + path + '/trial', { method: 'POST', body: '{}' });
  assert.equal(wrongType.status, 415);
  const wrongStructure = await requestJson(origin, path + '/trial', []);
  assert.equal(wrongStructure.status, 400);
  const tooLarge = await requestJson(origin, path + '/preview', { data: 'A'.repeat(257 * 1024) });
  assert.equal(tooLarge.status, 413);
  assert.equal((await tooLarge.json()).code, 'body-limit');
  const repeated = await fetch(origin + path + '?version=1&version=2');
  assert.equal(repeated.status, 400);
  const absent = await fetch(origin + path + '?version=3');
  assert.equal(absent.status, 404);
  assert.equal((await absent.json()).code, 'version');
  assert.equal((await fetch(origin + '/?delivery=other')).status, 400);
  assert.equal((await fetch(origin + '/api/profiles/unknown/history')).status, 404);
});

test('构建清单与磁盘不一致时拒绝提供损坏资源', async t => {
  const { manifest, releasePath } = await start(t);
  const trial = manifest.bundles.split.find(asset => asset.module === 'trial-view.js');
  await writeFile(join(releasePath, 'split', trial.file), 'export {};');
  await assert.rejects(openRelease(releasePath), /发布资源无法通过清单校验/);
});
