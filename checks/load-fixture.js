import { writeFile } from 'node:fs/promises';
import { inspectDraft } from '../mapping/bindings.js';

const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const SCOPES = ['write', 'layout', 'present'];

const binding = (id, action, scope, ...sequence) => ({ id, action, scope, sequence });

// 固定的演示绑定：序列与生成负载处于互不重叠的前缀命名空间，
// 因此它们在任意负载档（300/600）下的分类结果都稳定可断言。
function fixedBindings() {
  return [
    // 同一动作「预览版面」在三个具体场景与全局的不同绑定，含同序列跨场景。
    binding('qv-preview-w', 'page-preview', 'write', 'F5'),
    binding('qv-preview-l', 'page-preview', 'layout', 'F5'),
    binding('qv-preview-p', 'page-preview', 'present', 'F6'),
    binding('qv-preview-all', 'page-preview', 'all', 'F7'),
    // 撰写场景的前缀链：短序列需要等待，中序列仍是前缀，深序列立即触发。
    binding('qv-w-short', 'find-note', 'write', 'Control+KeyK'),
    binding('qv-w-mid', 'insert-title', 'write', 'Control+KeyK', 'KeyT'),
    binding('qv-w-deep', 'save-draft', 'write', 'Control+KeyK', 'KeyT', 'KeyS'),
    // 排版场景复用同一组物理序列，但场景互斥，互不阻塞。
    binding('qv-l-short', 'find-note', 'layout', 'Control+KeyK'),
    binding('qv-l-mid', 'insert-title', 'layout', 'Control+KeyK', 'KeyT'),
    binding('qv-l-deep', 'save-draft', 'layout', 'Control+KeyK', 'KeyT', 'KeyS'),
    // 演示场景自己的前缀链。
    binding('qv-p-short', 'find-note', 'present', 'Control+KeyP'),
    binding('qv-p-long', 'insert-title', 'present', 'Control+KeyP', 'KeyN'),
    // 全局前缀链与全局叶子。
    binding('qv-g-short', 'find-note', 'all', 'Control+KeyG'),
    binding('qv-g-long', 'save-draft', 'all', 'Control+KeyG', 'KeyX'),
    binding('qv-global-open', 'open-draft', 'all', 'Control+KeyO'),
    binding('qv-global-save', 'save-draft', 'all', 'Control+KeyS'),
    binding('qv-global-stop', 'end-preview', 'all', 'Escape'),
  ];
}

// 生成一组全局互不相同的完整序列，杜绝任何同序列阻塞；只使用 desk 配列合法键。
function sequenceAllocator(used) {
  let bulkIndex = 0;
  const bulkSequence = () => {
    // Alt+字母 + 裸字母：26*26=676 个唯一组合，与固定 Control 前缀链不共享前缀。
    const first = LETTERS[bulkIndex % 26];
    const second = LETTERS[Math.floor(bulkIndex / 26) % 26];
    bulkIndex += 1;
    return ['Alt+Key' + first, 'Key' + second];
  };
  let fillerIndex = 0;
  const fillerSequence = () => {
    const kind = fillerIndex % 3;
    const letter = LETTERS[fillerIndex % 26];
    fillerIndex += 1;
    if (kind === 0) return ['Key' + letter];
    if (kind === 1) return ['Digit' + String(fillerIndex % 10)];
    return ['Shift+Key' + letter];
  };
  const take = maker => {
    for (let guard = 0; guard < 5000; guard++) {
      const sequence = maker();
      const key = sequence.join('|');
      if (!used.has(key)) {
        used.add(key);
        return sequence;
      }
    }
    throw new Error('序列空间耗尽');
  };
  return { takeBulk: () => take(bulkSequence), takeFiller: () => take(fillerSequence) };
}

/**
 * 构造恰好 count 项绑定的合法 desk 档案（inspectDraft 零阻塞）。
 * 其中 bulk 组全部引用同一动作 save-draft（保存草稿），保证常见关键词
 * 在 300/600 两档都匹配超过 80 行，用于验证明细表分页上限。
 */
export function buildLoadProfile(count) {
  if (!Number.isInteger(count) || count < 100 || count > 600) {
    throw new Error('负载档须为 100 到 600 的整数');
  }
  const fixed = fixedBindings();
  const used = new Set(fixed.map(b => b.sequence.join('|')));
  const allocator = sequenceAllocator(used);
  const FILLER_COUNT = 40;
  const bulkCount = count - fixed.length - FILLER_COUNT;
  if (bulkCount < 80) throw new Error('负载档不足以构造同名动作批量组');

  const bindings = [...fixed];
  for (let i = 0; i < bulkCount; i++) {
    bindings.push(binding(
      'bulk-save-' + String(i + 1).padStart(4, '0'),
      'save-draft',
      ['write', 'layout', 'present', 'all'][i % 4],
      ...allocator.takeBulk(),
    ));
  }
  const actions = ['open-draft', 'save-draft', 'find-note', 'insert-title', 'page-preview',
    'toggle-grid', 'align-items', 'zoom-selection', 'next-slide', 'previous-slide',
    'toggle-notes', 'end-preview'];
  for (let i = 0; i < FILLER_COUNT; i++) {
    bindings.push(binding(
      'filler-' + String(i + 1).padStart(3, '0'),
      actions[i % actions.length],
      SCOPES[i % SCOPES.length],
      ...allocator.takeFiller(),
    ));
  }
  const profile = { device: 'desk', gap: 500, bindings };
  const audit = inspectDraft(profile);
  if (audit.blockers.length) {
    throw new Error('负载档案不合法：' + audit.blockers.map(b => b.code + ':' + b.message).join('; '));
  }
  if (profile.bindings.length !== count) throw new Error('负载绑定数量不符');
  return profile;
}

export const LOAD_PROFILES = [
  { id: 'load-300', label: '三百项负载档案', count: 300 },
  { id: 'load-600', label: '六百项负载档案', count: 600 },
];

export async function writeLoadLedger(path) {
  const profiles = LOAD_PROFILES.map(spec => ({
    id: spec.id,
    label: spec.label,
    versions: [{
      number: 1,
      parent: null,
      timestamp: '2026-12-09T01:00:00.000Z',
      note: '验收负载档案 ' + spec.count + ' 项',
      snapshot: buildLoadProfile(spec.count),
    }],
  }));
  await writeFile(path, JSON.stringify({ schema: 1, profiles }) + '\n');
  return profiles;
}
