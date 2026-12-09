import { buildIndex } from './bindings.js';
import { allowedScope, getCatalog } from './devices.js';

export const QUERY_PAGE_SIZE = 80;
export const QUERY_SCOPES = ['write', 'layout', 'present'];

export const KIND = {
  IMMEDIATE: 'immediate',
  WAITING: 'waiting',
  UNUSABLE: 'unusable',
};

const kindRank = { immediate: 0, waiting: 1, unusable: 2 };

function catalogMaps() {
  const catalog = getCatalog();
  return {
    actions: new Map(catalog.actions.map(action => [action.id, action])),
    scopes: new Map(catalog.scopes.map(scope => [scope.id, scope])),
  };
}

export function normalizeKeyword(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().slice(0, 80) : '';
}

export function actionMatches(action, keyword) {
  if (!keyword) return true;
  return action.label.toLowerCase().includes(keyword) || action.id.toLowerCase().includes(keyword);
}

function terminalNode(root, sequence) {
  let node = root;
  for (const stroke of sequence) {
    node = node.next.get(stroke);
    if (!node) return null;
  }
  return node;
}

function descendantBindings(node, prefixLength) {
  const found = [];
  const walk = current => {
    for (const entry of current.entries) {
      if (entry.sequence.length > prefixLength) found.push(entry);
    }
    for (const child of current.next.values()) walk(child);
  };
  walk(node);
  return found;
}

function hintFor(row, gap, extensions, scopeLabel, sceneLabel) {
  if (row.kind === KIND.UNUSABLE) {
    return '属于「' + scopeLabel + '」场景，当前「' + sceneLabel + '」中不会触发这项绑定';
  }
  if (row.kind === KIND.WAITING) {
    const longer = extensions.slice(0, 2).map(item =>
      '「' + item.actionLabel + '」(' + item.sequence.join(' ') + ')').join('、');
    return '是更长序列的前缀：输完后需等待 ' + gap + ' 毫秒，超时先触发本动作' +
      (longer ? '；窗口内继续输入 ' + longer + ' 则改触发更长动作' : '');
  }
  return '序列完整且没有更长的后续组合，输完全部按键后立即触发';
}

/**
 * Analyze one official snapshot for a concrete current scene.
 * Every binding is classified against the same trie the trial engine builds,
 * so the verdict matches what POST /trial would actually do.
 */
export function analyzeQuery(profile, scope, keywordInput = '') {
  const { actions, scopes } = catalogMaps();
  const scene = scopes.get(scope);
  if (!scene || scope === 'all') {
    throw new QueryError('query-scope', '请选择撰写、排版或演示中的一个当前场景');
  }
  const keyword = normalizeKeyword(keywordInput);
  const gap = profile.gap;
  const active = profile.bindings.filter(binding => allowedScope(binding.scope, scope));
  const activeIndex = buildIndex(active);

  const rows = profile.bindings.map(binding => {
    const action = actions.get(binding.action);
    const scopeRecord = scopes.get(binding.scope);
    const actionLabel = action?.label ?? binding.action;
    const scopeLabel = scopeRecord?.label ?? binding.scope;
    const global = binding.scope === 'all';
    const usable = global || binding.scope === scope;
    let kind = KIND.UNUSABLE;
    let extensions = [];
    if (usable) {
      const node = terminalNode(activeIndex, binding.sequence);
      if (node && node.next.size > 0) {
        kind = KIND.WAITING;
        extensions = descendantBindings(node, binding.sequence.length)
          .sort((a, b) => a.sequence.length - b.sequence.length || a.id.localeCompare(b.id));
      } else {
        kind = KIND.IMMEDIATE;
      }
    }
    const row = {
      id: binding.id,
      action: binding.action,
      actionLabel,
      family: action?.family ?? '',
      scope: binding.scope,
      scopeLabel,
      global,
      sequence: binding.sequence,
      kind,
      usable,
      waitMs: kind === KIND.WAITING ? gap : null,
      extensions: extensions.map(item => ({
        id: item.id,
        action: item.action,
        actionLabel: actions.get(item.action)?.label ?? item.action,
        sequence: item.sequence,
      })),
      matched: actionMatches(action ?? { label: binding.action, id: binding.action }, keyword),
    };
    row.note = hintFor(row, gap, row.extensions, scopeLabel, scene.label);
    row.script = buildBindingScript(row, gap);
    return row;
  });

  const matchedRows = rows.filter(row => row.matched);
  const rank = row => kindRank[row.kind];
  matchedRows.sort((a, b) =>
    rank(a) - rank(b) ||
    a.actionLabel.localeCompare(b.actionLabel, 'zh-Hans-CN') ||
    Number(b.global) - Number(a.global) ||
    a.scope.localeCompare(b.scope) ||
    a.id.localeCompare(b.id));

  const countBy = (list, predicate) => list.filter(predicate).length;
  const summary = list => ({
    all: list.length,
    immediate: countBy(list, row => row.kind === KIND.IMMEDIATE),
    waiting: countBy(list, row => row.kind === KIND.WAITING),
    unusable: countBy(list, row => row.kind === KIND.UNUSABLE),
    global: countBy(list, row => row.global),
    scene: countBy(list, row => !row.global && row.usable),
  });

  return {
    scope,
    sceneLabel: scene.label,
    keyword,
    gap,
    pageSize: QUERY_PAGE_SIZE,
    totals: summary(matchedRows),
    allTotals: summary(rows),
    rows: matchedRows,
    unmatched: keyword ? rows.filter(row => !row.matched) : [],
  };
}

export class QueryError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Build the relative-time event script that drives one binding in the captured
 * scene. Tight 80ms steps stay inside the gap window; a closing wait resolves
 * any pending prefix (the waiting-class binding then fires on timeout).
 */
export function buildBindingScript(row, gap) {
  const lines = [];
  const step = 80;
  row.sequence.forEach((stroke, index) => {
    lines.push(String(index * step) + ' ' + stroke);
  });
  const lastTime = (row.sequence.length - 1) * step;
  lines.push(String(lastTime + (gap ?? 500) + 25) + ' wait');
  return lines.join('\n');
}
