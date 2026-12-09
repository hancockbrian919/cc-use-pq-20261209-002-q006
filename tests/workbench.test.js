import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { Ledger, persistLedger } from '../workbench/ledger.js';
import { Studio } from '../workbench/service.js';

const date = () => new Date('2026-12-09T00:38:00.000Z');

async function session(t, persist = persistLedger) {
  const directory = await mkdtemp(join(tmpdir(), 'test-keyboard-ledger-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'profiles.json');
  const ledger = await Ledger.open(path, persist);
  return { directory, path, studio: new Studio(ledger, date) };
}

function draftOf(studio, id = 'studio', number) {
  const { version } = studio.read(id, number);
  return { base: version.number, draft: version.snapshot, note: '核对样式之后改用新组合' };
}

function changeHeading(request, key = 'KeyY') {
  request.draft.bindings.find(binding => binding.id === 'heading').sequence[1] = key;
  return request;
}

test('档案目录和发布历史提供独立状态，读取返回隔离副本', async t => {
  const { studio } = await session(t);
  assert.deepEqual(studio.home().map(item => [item.id, item.head, item.count]), [
    ['studio', 1, 11],
    ['portable', 1, 6],
  ]);
  const snapshot = studio.read('studio', 1);
  snapshot.version.snapshot.bindings.length = 0;
  const catalog = studio.catalog();
  catalog.trials[0].text = '覆盖样例';
  assert.equal(studio.read('studio', 1).version.snapshot.bindings.length, 11);
  assert.equal(studio.history('studio')[0].count, 11);
  assert.match(studio.catalog().trials[0].text, /KeyT/);
  assert.throws(() => studio.read('missing'), error => error.status === 404 && error.code === 'profile');
  assert.throws(() => studio.read('studio', 2), error => error.status === 404 && error.code === 'version');
});

test('审查草稿返回实际变化和规则警告，且不移动正式版本', async t => {
  const { studio } = await session(t);
  const request = changeHeading(draftOf(studio));
  const result = studio.preview('studio', request);
  assert.deepEqual(result.changes.changed, [{ id: 'heading', fields: ['sequence'] }]);
  assert.equal(result.stale, false);
  assert.equal(result.compatible, true);
  assert.equal(result.changed, true);
  assert.ok(result.warnings.some(warning => warning.rows.includes('heading')));
  assert.equal(studio.read('studio').version.number, 1);
});

test('有冲突、缺少说明和无变化的发布均没有创建历史', async t => {
  const { studio } = await session(t);
  const initial = draftOf(studio);
  await assert.rejects(studio.publish('studio', initial), error => error.code === 'no-change');
  const invalid = changeHeading(draftOf(studio));
  invalid.draft.bindings.find(binding => binding.id === 'heading').sequence = ['Control+KeyK'];
  await assert.rejects(studio.publish('studio', invalid), error =>
    error.code === 'blocking' && error.details.some(reason => reason.rows.includes('notes')));
  invalid.note = '   ';
  await assert.rejects(studio.publish('studio', invalid), error => error.code === 'note');
  assert.equal(studio.history('studio').length, 1);
  assert.equal(studio.home()[0].head, 1);
});

test('发布新版本后，原版本的档案、导出和回放仍固定', async t => {
  const { studio, path } = await session(t);
  const original = studio.export('studio', 1);
  const changed = changeHeading(draftOf(studio));
  const published = await studio.publish('studio', changed);
  changed.draft.bindings.length = 0;
  assert.equal(published.version.parent, 1);
  assert.equal(published.version.timestamp, date().toISOString());
  assert.deepEqual(studio.export('studio', 1), original);
  assert.equal(studio.export('studio', 2).bindings.length, 11);

  const events = [
    { time: 0, type: 'key', stroke: 'Control+KeyK' },
    { time: 200, type: 'key', stroke: 'KeyY' },
  ];
  const oldTrial = studio.trial('studio', { version: 1, scope: 'write', events });
  const newTrial = studio.trial('studio', { scope: 'write', events });
  assert.equal(oldTrial.outcomes[0].action, 'find-note');
  assert.equal(newTrial.outcomes[0].action, 'insert-title');
  assert.equal(newTrial.version, 2);
  const persisted = new Studio(await Ledger.open(path));
  assert.deepEqual(persisted.export('studio'), studio.export('studio'));
  assert.deepEqual(persisted.history('studio').map(item => [item.number, item.parent]), [[2, 1], [1, null]]);
});

test('基线过时不采纳新档案，草稿仍可用自己的版本回放', async t => {
  const { studio } = await session(t);
  const first = changeHeading(draftOf(studio), 'KeyX');
  const second = changeHeading(draftOf(studio), 'KeyY');
  await studio.publish('studio', first);
  const review = studio.preview('studio', second);
  assert.deepEqual([review.base, review.head, review.stale], [1, 2, true]);
  await assert.rejects(studio.publish('studio', second), error =>
    error.code === 'head-moved' && error.details.head === 2 && error.details.expected === 1);
  const trial = studio.trial('studio', {
    version: 1,
    draft: second.draft,
    scope: 'write',
    events: [{ time: 0, type: 'key', stroke: 'Control+KeyK' }, { time: 10, type: 'key', stroke: 'KeyY' }],
  });
  assert.equal(trial.source, 'draft');
  assert.equal(trial.version, 1);
  assert.equal(trial.outcomes[0].action, 'insert-title');
  assert.equal(studio.export('studio').bindings.find(row => row.id === 'heading').sequence[1], 'KeyX');
});

test('竞争正式版本只接受一次，其他档案可独立前进', async t => {
  const { studio } = await session(t);
  const first = changeHeading(draftOf(studio), 'KeyX');
  const second = changeHeading(draftOf(studio), 'KeyY');
  const portable = draftOf(studio, 'portable');
  portable.draft.gap = 780;
  const results = await Promise.allSettled([
    studio.publish('studio', first),
    studio.publish('studio', second),
    studio.publish('portable', portable),
  ]);
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.equal(results[1].reason.code, 'head-moved');
  assert.deepEqual(studio.home().map(profile => profile.head), [2, 2]);
  assert.equal(studio.export('studio').bindings.find(row => row.id === 'heading').sequence[1], 'KeyX');
  assert.equal(studio.export('portable').gap, 780);
});

test('持久化失败后版本与基线仍可服务，重试只产生一次提交', async t => {
  let shouldFail = false;
  const { studio, path, directory } = await session(t, async (filename, state) => {
    if (shouldFail) throw new Error('模拟档案目录写入失败');
    await persistLedger(filename, state);
  });
  const before = await readFile(path, 'utf8');
  const delta = changeHeading(draftOf(studio));
  shouldFail = true;
  await assert.rejects(studio.publish('studio', delta), /模拟档案目录写入失败/);
  assert.equal(await readFile(path, 'utf8'), before);
  assert.equal(studio.read('studio').version.number, 1);
  shouldFail = false;
  await studio.publish('studio', delta);
  assert.equal(studio.read('studio').version.number, 2);
  assert.deepEqual(await readdir(directory), ['profiles.json']);
});

test('坏掉的档案历史会报告错误并保留输入文件', async t => {
  const { path } = await session(t);
  const body = await readFile(path, 'utf8');
  const corrupted = JSON.parse(body);
  corrupted.profiles[0].versions[0].number = 2;
  await writeFile(path, JSON.stringify(corrupted));
  await assert.rejects(Ledger.open(path), /档案历史不完整/);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), corrupted);
  await writeFile(path, '无法解析');
  await assert.rejects(Ledger.open(path), SyntaxError);
  assert.equal(await readFile(path, 'utf8'), '无法解析');
});

test('试按输入错误与草稿规则错误通过公开状态区分', async t => {
  const { studio } = await session(t);
  assert.throws(() => studio.trial('studio', { draft: {} }), error => error.code === 'trial-base');
  assert.throws(() => studio.trial('studio', { version: 1, draft: {} }), error => error.code === 'blocking');
  assert.throws(() => studio.trial('studio', { version: '1' }), error => error.code === 'base');
  assert.throws(() => studio.trial('studio', { version: 1, scope: 'write', events: [{ type: 'wait', time: -1 }] }),
    error => error.code === 'event-time' && error.status === 422);
});
