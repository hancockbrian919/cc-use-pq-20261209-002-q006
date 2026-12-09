import { button, field, heading, node, reportError, select, table } from './dom.js';

function makeDraft(profile) {
  return {
    base: profile.version.number,
    snapshot: structuredClone(profile.version.snapshot),
    note: '',
  };
}

function issueList(title, issues, kind) {
  if (!issues.length) return null;
  return node('div', { className: 'notice ' + kind },
    node('h3', {}, title),
    node('ul', {}, issues.map(issue =>
      node('li', {}, (issue.rows.length ? issue.rows.join(' / ') + ' · ' : '') + issue.message))),
  );
}

function showReview(target, review) {
  const changes = review.changes;
  target.replaceChildren(...[
    review.stale ? node('p', { className: 'notice error' },
      '编辑基线 v' + review.base + '，当前正式版 v' + review.head) : null,
    issueList('阻塞问题', review.blockers, 'error'),
    issueList('需要确认的等待', review.warnings, 'warning'),
    changes ? node('p', { className: 'notice' },
      changes.added.length + ' 项新增 · ' + changes.changed.length + ' 项修改 · ' +
      changes.removed.length + ' 项删除' + (changes.device ? ' · 更换配列' : '') +
      (changes.gap ? ' · 更新等待时间' : '')) : null,
  ].filter(Boolean));
}

function rowRecord(binding, index, context, refresh, remove, device) {
  const action = select('动作 ' + binding.id, context.catalog.actions, binding.action);
  const scope = select('场景 ' + binding.id, context.catalog.scopes, binding.scope);
  const sequence = node('input', {
    'aria-label': '序列 ' + binding.id,
    size: 30,
    value: binding.sequence.join(' '),
    list: 'device-key-codes',
  });
  const keyList = index === 0 ? node('datalist', { id: 'device-key-codes' },
    device.codes.map(code => node('option', { value: code }))) : null;
  action.addEventListener('change', () => {
    binding.action = action.value;
    refresh();
  });
  scope.addEventListener('change', () => {
    binding.scope = scope.value;
    refresh();
  });
  sequence.addEventListener('input', () => {
    binding.sequence = sequence.value.trim().split(/\s+/).filter(Boolean);
    refresh();
  });
  return [binding.id, action, scope, node('div', {}, sequence, keyList), button('删除 ' + binding.id, remove)];
}

export function render(context) {
  let draft = context.draft ?? makeDraft(context.profile);
  let epoch = 0;
  let pending = false;
  const { mount, api, catalog, profile } = context;
  const review = node('div', { id: 'review-result', role: 'status', 'aria-live': 'polite' });
  const editorTable = node('div');
  const baseStatus = node('p', { className: 'notice', id: 'draft-base' });
  const device = select('物理配列', catalog.devices, draft.snapshot.device);
  const gap = node('input', { type: 'number', min: 200, max: 2000, step: 10, value: draft.snapshot.gap });
  const note = node('input', { type: 'text', maxLength: 200, value: draft.note, placeholder: '说明本次修改的用途' });
  const release = button('发布正式版本', publish, 'primary');
  const preview = button('校验变更', validate);
  const sandbox = button('试按当前草稿', () => context.openTrial(draft.base, true));
  const add = button('添加绑定', addBinding);

  function invalidate() {
    epoch++;
    context.saveDraft(draft);
    review.replaceChildren();
    release.disabled = true;
    sandbox.disabled = true;
  }

  function updateTable() {
    const selected = catalog.devices.find(item => item.id === draft.snapshot.device);
    editorTable.replaceChildren(table(['标识', '动作', '场景', '物理键序列', '操作'],
      draft.snapshot.bindings.map((binding, index) => rowRecord(binding, index, context, invalidate, () => {
        if (pending) return;
        draft.snapshot.bindings.splice(index, 1);
        invalidate();
        updateTable();
      }, selected))));
    add.disabled = pending || draft.snapshot.bindings.length >= catalog.limits.rows;
  }

  function addBinding() {
    const known = new Set(draft.snapshot.bindings.map(binding => binding.id));
    let number = 1;
    while (known.has('custom-' + number)) number++;
    draft.snapshot.bindings.push({
      id: 'custom-' + number,
      action: catalog.actions[0].id,
      scope: 'write',
      sequence: [],
    });
    invalidate();
    updateTable();
  }

  function updateBase() {
    baseStatus.textContent = '编辑基线 v' + draft.base + (draft.base !== profile.version.number
      ? ' · 当前正式版 v' + profile.version.number : '');
  }

  function reset() {
    draft = makeDraft(profile);
    device.value = draft.snapshot.device;
    gap.value = draft.snapshot.gap;
    note.value = draft.note;
    invalidate();
    updateBase();
    updateTable();
  }

  async function validate() {
    const revision = ++epoch;
    preview.disabled = true;
    release.disabled = true;
    sandbox.disabled = true;
    try {
      const result = await api.preview({ base: draft.base, draft: draft.snapshot });
      if (!context.active() || revision !== epoch) return;
      showReview(review, result);
      release.disabled = !result.compatible || !result.changed || result.stale;
      sandbox.disabled = !result.compatible;
    } catch (error) {
      if (context.active() && revision === epoch) reportError(review, error);
    } finally {
      if (context.active()) preview.disabled = pending;
    }
  }

  async function publish() {
    pending = true;
    const group = mount.querySelector('fieldset');
    group.disabled = true;
    try {
      await api.publish({ base: draft.base, draft: draft.snapshot, note: draft.note });
      context.forgetDraft();
      if (context.active()) await context.published();
    } catch (error) {
      if (context.active()) {
        reportError(review, error);
        release.disabled = error.code !== 'note';
      }
    } finally {
      pending = false;
      group.disabled = false;
    }
  }

  device.addEventListener('change', () => {
    draft.snapshot.device = device.value;
    invalidate();
    updateTable();
  });
  gap.addEventListener('input', () => {
    draft.snapshot.gap = gap.value === '' ? null : Number(gap.value);
    invalidate();
  });
  note.addEventListener('input', () => {
    draft.note = note.value;
    context.saveDraft(draft);
  });

  updateBase();
  updateTable();
  invalidate();
  mount.replaceChildren(
    heading('编辑物理键绑定', '组合以空格隔开，修饰键和物理键以 + 相连'),
    baseStatus,
    node('fieldset', {},
      node('div', { className: 'fields' },
        field('物理配列', device), field('组合等待毫秒数', gap),
        button('从当前正式版重开', reset)),
      editorTable,
      node('div', { className: 'actions' }, add, preview, sandbox),
      field('发布说明', note),
      review,
      node('div', { className: 'actions' }, release),
    ),
  );
}
