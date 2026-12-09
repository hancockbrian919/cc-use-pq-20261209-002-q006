import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runTrial } from '../mapping/trial.js';
import { initialProfiles } from '../workbench/fixtures.js';

const profile = () => structuredClone(initialProfiles[0].profile);
const key = (time, stroke, extra) => ({ time, type: 'key', stroke, ...extra });
const wait = time => ({ time, type: 'wait' });
const scope = (time, scope) => ({ time, type: 'scope', scope });
const cancel = time => ({ time, type: 'cancel' });
const run = (events, workspace = 'write', config = profile()) => runTrial(config, { scope: workspace, events });

test('较长序列在窗口内优先，并允许下一条全局指令', () => {
  const report = run([key(0, 'Control+KeyK'), key(180, 'KeyT'), key(180, 'Control+KeyS')]);
  assert.deepEqual(report.outcomes.map(event => [event.time, event.action]), [
    [180, 'insert-title'],
    [180, 'save-draft'],
  ]);
  assert.equal(report.pending, null);
  assert.equal(report.clock, 180);
});

test('序列只匹配当前场景，排版前缀不会继承撰写动作', () => {
  const report = run([key(0, 'Control+KeyK'), key(120, 'KeyT')], 'layout');
  assert.deepEqual(report.outcomes.map(event => [event.type, event.action ?? event.stroke, event.reason]), [
    ['action', 'page-preview', 'different-key'],
    ['unmatched', 'KeyT', undefined],
  ]);
  assert.equal(report.finalScope, 'layout');
});

test('待定输出包含真正的到期时间，超过窗口仍按到期而非下一事件计时', () => {
  const waiting = run([key(90, 'Control+KeyK'), wait(639)]);
  assert.deepEqual(waiting.pending, { sequence: ['Control+KeyK'], expires: 640, action: 'find-note' });
  assert.deepEqual(waiting.outcomes, []);
  const expired = run([key(90, 'Control+KeyK'), wait(1700)]);
  assert.equal(expired.outcomes[0].time, 640);
  assert.equal(expired.outcomes[0].reason, 'timeout');
  assert.equal(expired.pending, null);
  assert.equal(expired.clock, 1700);
});

test('到期与下一组合同时发生时先结束前缀', () => {
  const before = run([key(0, 'Control+KeyK'), key(549, 'KeyT')]);
  assert.deepEqual(before.outcomes.map(event => event.action), ['insert-title']);
  const at = run([key(0, 'Control+KeyK'), key(550, 'KeyT')]);
  assert.deepEqual(at.outcomes.map(event => [event.type, event.action ?? event.stroke]), [
    ['action', 'find-note'],
    ['unmatched', 'KeyT'],
  ]);
});

test('不匹配的下一键仍从根节点匹配自身的快捷操作', () => {
  const report = run([key(0, 'Control+KeyK'), key(250, 'Control+KeyO')]);
  assert.deepEqual(report.outcomes.map(event => [event.action, event.reason, event.time]), [
    ['find-note', 'different-key', 250],
    ['open-draft', 'complete', 250],
  ]);
});

test('切换真实场景使未完成动作失效，重复选择当前场景继续等待', () => {
  const report = run([
    key(0, 'Control+KeyK'),
    scope(100, 'write'),
    scope(230, 'layout'),
    key(300, 'Control+KeyK'),
    key(450, 'KeyG'),
  ]);
  assert.deepEqual(report.outcomes.map(event => [event.type, event.scope, event.reason]), [
    ['discard', 'write', 'scope'],
    ['action', 'layout', 'complete'],
  ]);
  assert.equal(report.outcomes[1].action, 'toggle-grid');
});

test('超时已经发生时，后续切换或取消不撤销动作', () => {
  const report = run([key(0, 'Control+KeyK'), scope(700, 'present'), cancel(750), key(800, 'ArrowLeft')]);
  assert.deepEqual(report.outcomes.map(event => [event.action, event.scope]), [
    ['find-note', 'write'],
    ['previous-slide', 'present'],
  ]);
});

test('用户主动取消只丢弃待定序列，不改变后续场景', () => {
  const report = run([key(0, 'Control+KeyK'), cancel(35), wait(700), key(720, 'Control+KeyO')]);
  assert.deepEqual(report.outcomes.map(event => [event.type, event.reason]), [
    ['discard', 'cancel'],
    ['action', 'complete'],
  ]);
  assert.equal(report.outcomes[1].action, 'open-draft');
  assert.equal(report.finalScope, 'write');
});

test('长按造成的重复事件不重启或完成按键序列', () => {
  const report = run([key(0, 'Control+KeyK'), key(400, 'KeyT', { repeat: true }), wait(600)]);
  assert.deepEqual(report.outcomes.map(event => [event.action, event.time]), [['find-note', 550]]);
  const ordinary = run([key(0, 'Control+KeyK'), key(400, 'KeyT', { repeat: false }), wait(600)]);
  assert.deepEqual(ordinary.outcomes.map(event => [event.action, event.time]), [['insert-title', 400]]);
});

test('三步路径可以延长窗口，仍保留已经完整匹配的最深动作', () => {
  const custom = profile();
  custom.bindings.push({
    id: 'deep-heading',
    action: 'save-draft',
    scope: 'write',
    sequence: ['Control+KeyK', 'KeyT', 'KeyS'],
  });
  const report = run([key(10, 'Control+KeyK'), key(400, 'KeyT'), wait(800)], 'write', custom);
  assert.deepEqual(report.pending, { sequence: ['Control+KeyK', 'KeyT'], expires: 950, action: 'insert-title' });
  const expired = run([key(10, 'Control+KeyK'), key(400, 'KeyT'), wait(950)], 'write', custom);
  assert.deepEqual(expired.outcomes.map(event => [event.action, event.time]), [['insert-title', 950]]);
});

test('只有较长序列时，前缀超时会有解释但没有动作', () => {
  const custom = profile();
  custom.bindings = custom.bindings.filter(item => item.id === 'heading');
  const report = run([key(0, 'Control+KeyK'), wait(551)], 'write', custom);
  assert.deepEqual(report.outcomes, [{
    type: 'discard',
    time: 550,
    reason: 'timeout',
    sequence: ['Control+KeyK'],
    scope: 'write',
  }]);
  assert.equal(report.pending, null);
});

test('拒绝乱序、无效时钟、未知场景和过长的回放', () => {
  assert.throws(() => run([wait(12), wait(11)]), error => error.code === 'event-time');
  assert.throws(() => run([wait(86400001)]), error => error.code === 'event-time');
  assert.throws(() => run([wait(0.1)]), error => error.code === 'event-time');
  assert.throws(() => run([scope(0, 'all')]), error => error.code === 'event-scope');
  assert.throws(() => run([], 'all'), error => error.code === 'initial-scope');
  assert.throws(() => run(Array(181).fill(wait(0))), error => error.code === 'events');
  assert.throws(() => run([key(0, 'KeyA', { repeat: 1 })]), error => error.code === 'repeat');
  assert.throws(() => run([{ time: 0, type: 'unknown' }]), error => error.code === 'event-type');
});

test('多次回放不共享待定状态，重复调用返回同一结果', () => {
  const shared = profile();
  const start = [key(0, 'Control+KeyK')];
  const first = run(start, 'write', shared);
  const separate = run([key(0, 'KeyT')], 'write', shared);
  const second = run(start, 'write', shared);
  assert.deepEqual(first, second);
  assert.equal(separate.outcomes[0].type, 'unmatched');
  assert.equal(separate.pending, null);
});
