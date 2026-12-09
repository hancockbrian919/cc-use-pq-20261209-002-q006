const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => 'Key' + letter);
const DIGITS = [...'0123456789'].map(digit => 'Digit' + digit);
const NAVIGATION = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'];
const EDITING = ['Escape', 'Enter', 'Space', 'Tab', 'Backspace', 'Delete', 'Minus', 'Equal', 'Comma', 'Period', 'Slash'];
const FUNCTION = Array.from({ length: 12 }, (_, index) => 'F' + (index + 1));
const NUMBER_PAD = [...'0123456789'].map(digit => 'Numpad' + digit).concat('NumpadEnter', 'NumpadAdd');
export const MODIFIERS = ['Control', 'Alt', 'Shift', 'Meta'];

const makeDevice = (id, label, groups, unavailable) => ({
  id,
  label,
  groups,
  unavailable,
  codes: [...new Set(groups.flatMap(group => group.codes))],
});

const commonGroups = [
  { label: '字母', codes: LETTERS },
  { label: '数字', codes: DIGITS },
  { label: '编辑', codes: EDITING },
  { label: '方向', codes: NAVIGATION.slice(0, 4) },
];

const desktop = makeDevice('desk', '桌面全尺寸', [
  ...commonGroups,
  { label: '功能', codes: FUNCTION },
  { label: '扩展方向', codes: NAVIGATION.slice(4) },
  { label: '数字区', codes: NUMBER_PAD },
], ['Alt+F4', 'Meta+KeyL']);

const portable = makeDevice('travel', '便携配列', [
  ...commonGroups,
  { label: '功能', codes: FUNCTION.slice(0, 6) },
], ['Alt+Tab', 'Meta+KeyL']);

const devices = new Map([
  [desktop.id, desktop],
  [portable.id, portable],
]);

const scopes = [
  { id: 'all', label: '全部场景' },
  { id: 'write', label: '撰写' },
  { id: 'layout', label: '排版' },
  { id: 'present', label: '演示' },
];

const actions = [
  { id: 'open-draft', label: '打开草稿', family: '文稿' },
  { id: 'save-draft', label: '保存草稿', family: '文稿' },
  { id: 'find-note', label: '查询笔记', family: '文稿' },
  { id: 'insert-title', label: '插入标题', family: '文稿' },
  { id: 'page-preview', label: '预览版面', family: '布局' },
  { id: 'toggle-grid', label: '切换参考线', family: '布局' },
  { id: 'align-items', label: '对齐元素', family: '布局' },
  { id: 'zoom-selection', label: '缩放选区', family: '布局' },
  { id: 'next-slide', label: '下一页', family: '演示' },
  { id: 'previous-slide', label: '上一页', family: '演示' },
  { id: 'toggle-notes', label: '切换讲稿', family: '演示' },
  { id: 'end-preview', label: '结束预演', family: '演示' },
];

export const actionId = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const hasAction = id => actions.some(action => action.id === id);
export const hasScope = id => scopes.some(scope => scope.id === id);
export const getDevice = id => devices.get(id);
export const allowedScope = (scope, active) => scope === 'all' || scope === active;
export const sharedScope = (left, right) => left === right || left === 'all' || right === 'all';
export const getCatalog = () => structuredClone({
  devices: [...devices.values()],
  scopes,
  actions,
  modifiers: MODIFIERS,
  limits: { rows: 600, sequence: 3, gap: [200, 2000], trial: 180 },
});

export function describeAction(id) {
  return actions.find(action => action.id === id)?.label ?? id;
}

export function describeScope(id) {
  return scopes.find(scope => scope.id === id)?.label ?? id;
}

export function describeKey(code) {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return '数字区 ' + code.slice(6);
  return code;
}
