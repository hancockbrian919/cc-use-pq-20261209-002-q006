import { button, field, heading, keySequence, node, reportError, select, table } from './dom.js';

const reasons = {
  complete: '序列完成',
  timeout: '等待结束',
  'different-key': '输入了其他键',
  scope: '切换场景',
  cancel: '取消试按',
};

function parseLine(line, index) {
  const match = line.trim().match(/^(\d+)\s+(\S+)$/);
  if (!match) throw new Error('第 ' + (index + 1) + ' 行需要毫秒数和一个事件');
  const time = Number(match[1]);
  const token = match[2];
  if (token === 'wait' || token === 'cancel') return { time, type: token };
  if (token.startsWith('@')) return { time, type: 'scope', scope: token.slice(1) };
  if (token.startsWith('~')) return { time, type: 'key', stroke: token.slice(1), repeat: true };
  return { time, type: 'key', stroke: token };
}

function parseEvents(value) {
  const events = [];
  for (const [index, line] of value.split('\n').entries()) {
    if (line.trim()) events.push(parseLine(line, index));
  }
  return events;
}

function outcomeCells(entry, labels) {
  const strokes = entry.sequence ?? [entry.stroke];
  return [
    entry.time + ' ms',
    labels.scope(entry.scope),
    keySequence(strokes),
    entry.type === 'action' ? labels.action(entry.action) : entry.type === 'discard' ? '取消待定序列' : '无匹配',
    reasons[entry.reason] ?? '',
  ];
}

function showReport(report, labels) {
  const source = report.source === 'draft' ? '基于 v' + report.version + ' 的草稿' : '正式版 v' + report.version;
  const pending = report.pending;
  return node('section', { 'aria-label': '试按结果' },
    heading(source, '结束场景 ' + labels.scope(report.finalScope) + ' · 时钟 ' + report.clock + ' ms'),
    report.outcomes.length
      ? table(['时间', '场景', '组合', '动作', '原因'], report.outcomes.map(entry => outcomeCells(entry, labels)))
      : node('p', { className: 'notice' }, '尚未产生动作'),
    pending ? node('p', { className: 'notice warning' },
      '待定 ', keySequence(pending.sequence), ' · 等待至 ' + pending.expires + ' ms',
      pending.action ? ' · 超时触发 ' + labels.action(pending.action) : null) : null,
  );
}

export async function render(context) {
  const profiles = await context.api.history();
  if (!context.active()) return;
  const intent = context.intent ?? null;
  const choices = profiles.map(profile => ({ id: profile.number, label: '正式版 v' + profile.number }));
  if (context.draft) choices.unshift({ id: 'draft', label: '编辑草稿 · v' + context.draft.base });
  const chosen = context.draftTrial ? 'draft'
    : intent ? intent.version
    : context.trialVersion ?? context.profile.version.number;
  const source = select('试按来源', choices, chosen);
  const scope = select('起始场景', context.catalog.scopes.filter(item => item.id !== 'all'),
    intent ? intent.scope : 'write');
  const sampleOptions = intent
    ? [{ id: 'query-binding', label: '查询结果绑定（已填入）' }, ...context.catalog.trials]
    : context.catalog.trials;
  const sample = select('试按样例', sampleOptions, intent ? 'query-binding' : context.catalog.trials[0].id);
  const input = node('textarea', { 'aria-label': '试按序列', rows: 7, maxLength: 16000 });
  const result = node('div', { id: 'trial-result', role: 'status' });
  const launch = button('回放试按', play, 'primary');
  const back = intent && context.backToQuery
    ? button('← 返回查询结果', () => context.backToQuery(), 'back-query-btn') : null;
  const intentNote = intent
    ? node('p', { className: 'notice query-trial-context', 'data-query-trial': intent.rowId ?? '' },
      '来自动作查找：绑定 ', node('code', {}, intent.rowId ?? ''),
      '（' + intent.actionLabel + '）。回放固定使用查到时的正式版 v' + intent.version +
      ' 与「' + context.labels.scope(intent.scope) + '」场景，事件已按该绑定的组合填好并自动回放。')
    : null;
  let revision = 0;

  function invalidate() {
    revision++;
    result.replaceChildren();
  }

  function useSample() {
    const fixture = context.catalog.trials.find(candidate => candidate.id === sample.value);
    if (!fixture) return;
    scope.value = fixture.scope;
    input.value = fixture.text;
    invalidate();
  }

  async function play() {
    const requestRevision = ++revision;
    launch.disabled = true;
    try {
      const body = { scope: scope.value, events: parseEvents(input.value) };
      if (source.value === 'draft') {
        body.version = context.draft.base;
        body.draft = context.draft.snapshot;
      } else {
        body.version = Number(source.value);
      }
      const report = await context.api.trial(body);
      if (context.active() && revision === requestRevision) result.replaceChildren(showReport(report, context.labels));
    } catch (error) {
      if (context.active() && revision === requestRevision) reportError(result, error);
    } finally {
      launch.disabled = false;
    }
  }

  for (const control of [source, scope, input]) control.addEventListener('input', invalidate);
  sample.addEventListener('change', useSample);
  context.mount.replaceChildren(
    heading('试按回放', '以相对时间录入测试事件。试按使用这里的序列，不读取实际键盘记录。'),
    intentNote,
    node('div', { className: 'fields' }, field('来源', source), field('起始场景', scope), field('样例', sample)),
    field('试按事件', input),
    node('p', { className: 'muted' }, '每行输入相对毫秒数和事件。用 @layout 切换场景，wait 等待，cancel 取消，~ 标记长按产生的重复事件。'),
    node('div', { className: 'actions' }, launch, back),
    result,
  );

  if (intent) {
    input.value = intent.text;
    play();
  } else {
    useSample();
  }
}
