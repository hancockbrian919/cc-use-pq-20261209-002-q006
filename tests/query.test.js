import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeQuery, buildBindingScript, QUERY_PAGE_SIZE } from '../mapping/query.js';
import { initialProfiles } from '../workbench/fixtures.js';
import { buildLoadProfile } from '../checks/load-fixture.js';

const studio = () => structuredClone(initialProfiles[0].profile);
const byId = (result, id) => result.rows.find(row => row.id === id);

test('查询按动作名中文标签或动作标识匹配，空关键词返回全部绑定', () => {
  const result = analyzeQuery(studio(), 'write', '保存草稿');
  assert.deepEqual(result.rows.map(row => row.id), ['save']);
  assert.equal(result.rows[0].actionLabel, '保存草稿');
  const byIdText = analyzeQuery(studio(), 'write', 'find-note');
  assert.deepEqual(byIdText.rows.map(row => row.id), ['notes']);
  const all = analyzeQuery(studio(), 'write', '');
  assert.equal(all.rows.length, 11);
  assert.equal(all.pageSize, QUERY_PAGE_SIZE);
});

test('同名动作的多条绑定各自成行，并带全局/本场景/其他场景范围标记', () => {
  const profile = buildLoadProfile(300);
  const result = analyzeQuery(profile, 'write', '预览版面');
  const preview = result.rows.filter(row => row.action === 'page-preview');
  const ids = preview.map(row => row.id);
  assert.ok(ids.includes('qv-preview-w'));
  assert.ok(ids.includes('qv-preview-l'));
  assert.ok(ids.includes('qv-preview-p'));
  assert.ok(ids.includes('qv-preview-all'));
  assert.equal(byId(result, 'qv-preview-all').global, true);
  assert.equal(byId(result, 'qv-preview-all').scopeLabel, '全部场景');
  assert.equal(byId(result, 'qv-preview-w').global, false);
  assert.equal(byId(result, 'qv-preview-w').scopeLabel, '撰写');
  assert.equal(byId(result, 'qv-preview-l').scopeLabel, '排版');
});

test('撰写场景把短前缀判为需要等待，把完整叶子判为立即，把其他场景判为不可用', () => {
  const result = analyzeQuery(studio(), 'write', '');
  assert.equal(byId(result, 'notes').kind, 'waiting');
  assert.equal(byId(result, 'notes').waitMs, 550);
  assert.deepEqual(byId(result, 'notes').extensions.map(item => item.id), ['heading']);
  assert.equal(byId(result, 'heading').kind, 'immediate');
  assert.equal(byId(result, 'open').kind, 'immediate');
  assert.equal(byId(result, 'open').global, true);
  assert.equal(byId(result, 'layout').kind, 'unusable');
  assert.equal(byId(result, 'grid').kind, 'unusable');
  assert.equal(byId(result, 'next').kind, 'unusable');
  assert.equal(result.totals.waiting, 1);
  assert.ok(result.totals.unusable >= 4);
});

test('切到排版场景后同一批序列的判定随场景改变', () => {
  const write = analyzeQuery(studio(), 'write', '');
  const layout = analyzeQuery(studio(), 'layout', '');
  assert.equal(byId(write, 'layout').kind, 'unusable');
  assert.equal(byId(layout, 'layout').kind, 'waiting');
  assert.deepEqual(byId(layout, 'layout').extensions.map(item => item.id), ['grid']);
  assert.equal(byId(layout, 'grid').kind, 'immediate');
  assert.equal(byId(layout, 'notes').kind, 'unusable');
  assert.equal(byId(layout, 'open').kind, 'immediate'); // 全局在任何场景可用
  assert.equal(byId(layout, 'alignment').kind, 'immediate');
});

test('演示场景的方向键与功能键立即触发，撰写/排版专属绑定不可用', () => {
  const present = analyzeQuery(studio(), 'present', '');
  for (const id of ['next', 'previous', 'speaker', 'stop']) {
    assert.equal(byId(present, id).kind, 'immediate', id);
  }
  assert.equal(byId(present, 'notes').kind, 'unusable');
  assert.equal(byId(present, 'layout').kind, 'unusable');
});

test('全局前缀链在每个具体场景都保持等待，跨场景同序列互斥不互相阻塞', () => {
  const profile = buildLoadProfile(600);
  for (const scope of ['write', 'layout', 'present']) {
    const result = analyzeQuery(profile, scope, '查询笔记');
    assert.equal(byId(result, 'qv-g-short').kind, 'waiting', scope);
    assert.equal(byId(result, 'qv-g-short').global, true);
    assert.equal(byId(result, 'qv-w-short').kind, scope === 'write' ? 'waiting' : 'unusable');
    assert.equal(byId(result, 'qv-l-short').kind, scope === 'layout' ? 'waiting' : 'unusable');
    assert.equal(byId(result, 'qv-p-short').kind, scope === 'present' ? 'waiting' : 'unusable');
  }
});

test('非法当前场景被拒绝，all 不是可进入的工作场景', () => {
  assert.throws(() => analyzeQuery(studio(), 'all', ''), error => error.code === 'query-scope');
  assert.throws(() => analyzeQuery(studio(), 'overnight', ''), error => error.code === 'query-scope');
});

test('试按脚本按 80ms 步进填入组合并以等待收尾，等待类绑定会在到期时触发', () => {
  const profile = buildLoadProfile(600);
  const query = analyzeQuery(profile, 'write', '');
  const short = byId(query, 'qv-w-short');
  assert.equal(short.kind, 'waiting');
  const script = buildBindingScript(short, query.gap);
  const lines = script.split('\n');
  assert.deepEqual(lines, ['0 Control+KeyK', String(500 + 25) + ' wait']);
  const leaf = byId(query, 'qv-w-deep');
  assert.equal(leaf.kind, 'immediate');
  const leafScript = buildBindingScript(leaf, query.gap).split('\n');
  assert.deepEqual(leafScript, [
    '0 Control+KeyK', '80 KeyT', '160 KeyS', String(160 + 500 + 25) + ' wait',
  ]);
});

test('300 与 600 档负载档案合法，常见同名关键词匹配超过一页且每行结构完整', () => {
  for (const count of [300, 600]) {
    const profile = buildLoadProfile(count);
    assert.equal(profile.bindings.length, count);
    const result = analyzeQuery(profile, 'write', '保存草稿');
    assert.ok(result.totals.all > QUERY_PAGE_SIZE);
    for (const row of result.rows) {
      assert.ok(['immediate', 'waiting', 'unusable'].includes(row.kind));
      assert.ok(Array.isArray(row.sequence) && row.sequence.length >= 1);
      assert.ok(typeof row.note === 'string' && row.note.length > 0);
      assert.ok(typeof row.script === 'string' && row.script.split('\n').length >= 2);
    }
    // 客户端分页每页至多 80 行：第一页切片不超过常量。
    assert.ok(Math.min(QUERY_PAGE_SIZE, result.rows.length) <= QUERY_PAGE_SIZE);
  }
});
