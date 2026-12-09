import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIndex, changesMatter, describeChanges, inspectDraft, readStroke } from '../mapping/bindings.js';
import { getCatalog, getDevice } from '../mapping/devices.js';
import { initialProfiles } from '../workbench/fixtures.js';

const studio = () => structuredClone(initialProfiles[0].profile);
const row = (id, action, scope, ...sequence) => ({ id, action, scope, sequence });

test('仓库夹具可以在原配列发布，并解释较短序列的等待', () => {
  const result = inspectDraft(studio());
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.warnings.map(reason => reason.rows), [['notes', 'heading'], ['layout', 'grid']]);
  assert.deepEqual(result.warnings.map(reason => reason.scopes), [['write'], ['layout']]);
  assert.equal(result.profile.bindings.length, 11);
});

test('修饰键按固定顺序规范化，重复修饰键给出原因', () => {
  const device = getDevice('desk');
  assert.equal(readStroke(' Meta + Alt + Control + KeyA ', device), 'Control+Alt+Meta+KeyA');
  assert.throws(
    () => readStroke('Control+Control+KeyA', device),
    error => error.code === 'modifiers',
  );
  assert.throws(
    () => readStroke('control+KeyA', device),
    error => error.code === 'modifiers',
  );
});

test('设备由物理编码匹配，可以区分主回车和数字区回车', () => {
  const full = getDevice('desk');
  const portable = getDevice('travel');
  assert.equal(readStroke('Enter', full), 'Enter');
  assert.equal(readStroke('NumpadEnter', full), 'NumpadEnter');
  assert.throws(
    () => readStroke('NumpadEnter', portable),
    error => error.code === 'unknown-key',
  );
});

test('保留组合比较规范化值，而不是所有使用同一物理键的序列', () => {
  const device = getDevice('desk');
  assert.equal(readStroke('F4', device), 'F4');
  assert.equal(readStroke('Shift+F4', device), 'Shift+F4');
  assert.throws(
    () => readStroke(' Alt + F4 ', device),
    error => error.code === 'reserved',
  );
  assert.equal(readStroke('Alt+F4', getDevice('travel')), 'Alt+F4');
});

test('调用者可以修改目录副本而不会把未知物理键加入官方配列', () => {
  const catalog = getCatalog();
  const item = catalog.devices.find(device => device.id === 'desk');
  item.codes.push('Ghost');
  item.unavailable.splice(0);
  catalog.actions[0].label = '临时标签';
  assert.throws(() => readStroke('Ghost', getDevice('desk')), error => error.code === 'unknown-key');
  assert.throws(() => readStroke('Alt+F4', getDevice('desk')), error => error.code === 'reserved');
  assert.equal(getCatalog().actions[0].label, '打开草稿');
});

test('区分同一序列的互斥场景和覆盖所有场景的冲突', () => {
  const profile = studio();
  profile.bindings = [
    row('draft-find', 'find-note', 'write', 'Control+KeyK'),
    row('layout-grid', 'toggle-grid', 'layout', 'Control+KeyK'),
  ];
  assert.deepEqual(inspectDraft(profile).blockers, []);
  profile.bindings.push(row('global-action', 'open-draft', 'all', 'Control+KeyK'));
  const audit = inspectDraft(profile);
  assert.deepEqual(audit.blockers.map(item => item.rows), [
    ['draft-find', 'global-action'],
    ['layout-grid', 'global-action'],
  ]);
  assert.deepEqual(audit.blockers.map(item => item.scopes), [['write'], ['layout']]);
});

test('连续三步的较短路径只在共同场景产生待定警告', () => {
  const profile = studio();
  profile.bindings = [
    row('short', 'find-note', 'write', 'KeyK'),
    row('middle', 'insert-title', 'write', 'KeyK', 'KeyT'),
    row('long', 'save-draft', 'all', 'KeyK', 'KeyT', 'KeyS'),
    row('unrelated', 'page-preview', 'layout', 'KeyK', 'KeyP'),
  ];
  const audit = inspectDraft(profile);
  assert.deepEqual(audit.blockers, []);
  assert.deepEqual(audit.warnings.map(item => item.rows), [
    ['short', 'middle'],
    ['short', 'long'],
    ['middle', 'long'],
  ]);
});

test('重用绑定标识不能覆盖前一条，误填项不参与碰撞', () => {
  const profile = studio();
  profile.bindings = [
    row('same', 'find-note', 'write', 'KeyK'),
    row('same', 'toggle-grid', 'write', 'KeyK'),
    row('wrong', 'special', 'write', 'KeyK'),
  ];
  const audit = inspectDraft(profile);
  assert.deepEqual(audit.blockers.map(item => item.code), ['duplicate-id', 'action']);
  assert.equal(audit.profile.bindings.length, 1);
  assert.deepEqual(audit.warnings, []);
});

test('审查同时保留布局、行及等待约束定位', () => {
  const profile = studio();
  profile.device = 'travel';
  profile.gap = 199;
  profile.bindings.push(row('reserved', 'open-draft', 'write', 'Alt+Tab'));
  const audit = inspectDraft(profile);
  assert.deepEqual(audit.blockers.map(item => [item.code, item.rows]), [
    ['gap', []],
    ['unknown-key', ['alignment']],
    ['unknown-key', ['speaker']],
    ['reserved', ['reserved']],
  ]);
});

test('空配置有效，错误结构返回诊断并且不抛出内部异常', () => {
  const profile = studio();
  assert.deepEqual(inspectDraft({ ...profile, bindings: [] }).blockers, []);
  assert.deepEqual(inspectDraft(null).blockers.map(item => item.code), ['device', 'gap', 'bindings']);
  assert.deepEqual(inspectDraft({ ...profile, bindings: {} }).blockers.map(item => item.code), ['bindings']);
  const malformed = { ...profile, bindings: [null, row('two', 'find-note', 'editing', 'KeyC'), row('four', 'find-note', 'all')] };
  assert.deepEqual(inspectDraft(malformed).blockers.map(item => [item.code, item.rows]), [
    ['row-id', ['#1']],
    ['scope', ['two']],
    ['sequence', ['four']],
  ]);
});

test('绑定数量边界在全量审查前执行', () => {
  const profile = studio();
  profile.bindings = Array.from({ length: 601 }, (_, index) => row('many-' + index, 'find-note', 'write', 'KeyK'));
  assert.deepEqual(inspectDraft(profile).blockers.map(item => item.code), ['bindings']);
  assert.equal(inspectDraft(profile).profile, null);
});

test('索引把完整动作留在正确节点，独立序列不会继承前缀动作', () => {
  const entries = [
    row('find', 'find-note', 'write', 'KeyK'),
    row('title', 'insert-title', 'write', 'KeyK', 'KeyT'),
    row('save', 'save-draft', 'write', 'KeyS'),
  ];
  const index = buildIndex(entries);
  assert.deepEqual(index.entries, []);
  assert.deepEqual(index.next.get('KeyK').entries.map(entry => entry.id), ['find']);
  assert.deepEqual(index.next.get('KeyK').next.get('KeyT').entries.map(entry => entry.id), ['title']);
  assert.equal(index.next.get('KeyS').next.size, 0);
});

test('草稿差异在规范化后对比动作、场景与序列，忽略绑定次序', () => {
  const before = studio();
  const after = studio();
  after.bindings.reverse();
  after.bindings.find(binding => binding.id === 'open').sequence = [' Control + KeyO '];
  assert.equal(changesMatter(describeChanges(before, inspectDraft(after).profile)), false);
  const edited = after.bindings.find(binding => binding.id === 'notes');
  edited.scope = 'layout';
  edited.sequence = ['Control+KeyF'];
  after.bindings = after.bindings.filter(binding => binding.id !== 'stop');
  after.bindings.push(row('save-alt', 'save-draft', 'write', 'Alt+KeyS'));
  after.gap = 740;
  const delta = describeChanges(before, inspectDraft(after).profile);
  assert.deepEqual(delta, {
    added: ['save-alt'],
    removed: ['stop'],
    changed: [{ id: 'notes', fields: ['scope', 'sequence'] }],
    device: false,
    gap: true,
  });
  assert.equal(changesMatter(delta), true);
});
