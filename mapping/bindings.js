import { actionId, getDevice, hasAction, hasScope, MODIFIERS, sharedScope } from './devices.js';

export class MappingError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function readStroke(value, device) {
  if (typeof value !== 'string' || value.length > 80) {
    throw new MappingError('stroke', '请用物理键编码填写按键组合');
  }
  const pieces = value.split('+').map(part => part.trim());
  const code = pieces.pop();
  if (!device.codes.includes(code)) {
    throw new MappingError('unknown-key', '该配列没有物理键 ' + code);
  }
  if (pieces.some(part => !MODIFIERS.includes(part)) || new Set(pieces).size !== pieces.length) {
    throw new MappingError('modifiers', '组合中的修饰键无效或重复');
  }
  const canonical = [...MODIFIERS.filter(part => pieces.includes(part)), code].join('+');
  if (device.unavailable.includes(canonical)) {
    throw new MappingError('reserved', '配列保留了组合 ' + canonical);
  }
  return canonical;
}

function issue(code, message, rows = []) {
  return { code, message, rows };
}

function readBinding(input, device, seen, index) {
  const row = input?.id;
  const reference = typeof row === 'string' ? row : '#' + (index + 1);
  if (typeof row !== 'string' || !actionId.test(row) || row.length > 48) {
    throw new MappingError('row-id', '绑定标识需由短横线和小写字母或数字组成');
  }
  if (seen.has(row)) throw new MappingError('duplicate-id', '绑定标识重复 ' + reference);
  seen.add(row);
  if (!hasAction(input.action)) throw new MappingError('action', '该绑定引用了未知动作');
  if (!hasScope(input.scope)) throw new MappingError('scope', '该绑定引用了未知场景');
  if (!Array.isArray(input.sequence) || input.sequence.length < 1 || input.sequence.length > 3) {
    throw new MappingError('sequence', '每项绑定包含一到三个按键组合');
  }
  return {
    id: row,
    action: input.action,
    scope: input.scope,
    sequence: input.sequence.map(stroke => readStroke(stroke, device)),
  };
}

function createNode() {
  return { entries: [], next: new Map() };
}

export function buildIndex(bindings) {
  const root = createNode();
  for (const binding of bindings) {
    let node = root;
    for (const stroke of binding.sequence) {
      if (!node.next.has(stroke)) node.next.set(stroke, createNode());
      node = node.next.get(stroke);
    }
    node.entries.push(binding);
  }
  return root;
}

function compareEntries(left, right, relation, reasons) {
  if (!sharedScope(left.scope, right.scope)) return;
  const scopes = left.scope === right.scope
    ? [left.scope]
    : [left.scope === 'all' ? right.scope : left.scope];
  if (relation === 'same') {
    reasons.blockers.push({
      ...issue('collision', '同一场景的完整序列只能触发一个动作', [left.id, right.id]),
      scopes,
    });
  } else {
    reasons.warnings.push({
      ...issue('prefix', '较短序列要等待后续组合或超时', [left.id, right.id]),
      scopes,
    });
  }
}

function checkIndex(node, parentEntries, reasons) {
  for (let index = 0; index < node.entries.length; index++) {
    const entry = node.entries[index];
    for (const peer of node.entries.slice(index + 1)) {
      compareEntries(entry, peer, 'same', reasons);
    }
    for (const parent of parentEntries) {
      compareEntries(parent, entry, 'prefix', reasons);
    }
  }
  for (const child of node.next.values()) {
    checkIndex(child, parentEntries.concat(node.entries), reasons);
  }
}

export function inspectDraft(input) {
  const reasons = { blockers: [], warnings: [] };
  const device = getDevice(input?.device);
  if (!device) reasons.blockers.push(issue('device', '请选择已登记的物理配列'));
  const gap = input?.gap;
  if (!Number.isInteger(gap) || gap < 200 || gap > 2000) {
    reasons.blockers.push(issue('gap', '组合等待时间为 200 到 2000 毫秒'));
  }
  if (!Array.isArray(input?.bindings) || input.bindings.length > 600) {
    reasons.blockers.push(issue('bindings', '请提交不超过 600 项的绑定列表'));
    return { ...reasons, profile: null };
  }
  if (!device) return { ...reasons, profile: null };
  const seen = new Set();
  const bindings = [];
  for (const [index, candidate] of input.bindings.entries()) {
    try {
      bindings.push(readBinding(candidate, device, seen, index));
    } catch (error) {
      if (!(error instanceof MappingError)) throw error;
      const row = typeof candidate?.id === 'string' ? candidate.id.slice(0, 48) : '#' + (index + 1);
      reasons.blockers.push(issue(error.code, error.message, [row]));
    }
  }
  checkIndex(buildIndex(bindings), [], reasons);
  return {
    ...reasons,
    profile: { device: device.id, gap, bindings },
  };
}

export function describeChanges(previous, next) {
  const before = new Map(previous.bindings.map(binding => [binding.id, binding]));
  const after = new Map(next.bindings.map(binding => [binding.id, binding]));
  const added = [];
  const removed = [];
  const changed = [];
  const fields = ['action', 'scope', 'sequence'];
  for (const [id, binding] of after) {
    const prior = before.get(id);
    if (!prior) {
      added.push(id);
      continue;
    }
    const differences = fields.filter(field => JSON.stringify(prior[field]) !== JSON.stringify(binding[field]));
    if (differences.length) changed.push({ id, fields: differences });
  }
  for (const id of before.keys()) {
    if (!after.has(id)) removed.push(id);
  }
  return {
    added,
    removed,
    changed,
    device: previous.device !== next.device,
    gap: previous.gap !== next.gap,
  };
}

export function changesMatter(changes) {
  return Boolean(changes.device || changes.gap || changes.added.length ||
    changes.removed.length || changes.changed.length);
}
