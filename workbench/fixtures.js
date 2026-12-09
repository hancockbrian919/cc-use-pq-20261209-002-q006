const binding = (id, action, scope, ...sequence) => ({ id, action, scope, sequence });

export const initialProfiles = [
  {
    id: 'studio',
    label: '文稿工作室',
    profile: {
      device: 'desk',
      gap: 550,
      bindings: [
        binding('open', 'open-draft', 'all', 'Control+KeyO'),
        binding('save', 'save-draft', 'all', 'Control+KeyS'),
        binding('notes', 'find-note', 'write', 'Control+KeyK'),
        binding('heading', 'insert-title', 'write', 'Control+KeyK', 'KeyT'),
        binding('layout', 'page-preview', 'layout', 'Control+KeyK'),
        binding('grid', 'toggle-grid', 'layout', 'Control+KeyK', 'KeyG'),
        binding('alignment', 'align-items', 'layout', 'NumpadAdd'),
        binding('next', 'next-slide', 'present', 'ArrowRight'),
        binding('previous', 'previous-slide', 'present', 'ArrowLeft'),
        binding('speaker', 'toggle-notes', 'present', 'F8'),
        binding('stop', 'end-preview', 'present', 'Escape'),
      ],
    },
  },
  {
    id: 'portable',
    label: '便携演示',
    profile: {
      device: 'travel',
      gap: 450,
      bindings: [
        binding('save', 'save-draft', 'all', 'Control+KeyS'),
        binding('open', 'open-draft', 'write', 'Control+KeyO'),
        binding('preview', 'page-preview', 'layout', 'F5'),
        binding('next', 'next-slide', 'present', 'ArrowRight'),
        binding('previous', 'previous-slide', 'present', 'ArrowLeft'),
        binding('stop', 'end-preview', 'present', 'Escape'),
      ],
    },
  },
];

export const sampleTrials = [
  {
    id: 'studio-write',
    label: '撰写时选标题',
    scope: 'write',
    text: '0 Control+KeyK\n170 KeyT\n280 Control+KeyS',
  },
  {
    id: 'studio-switch',
    label: '等待期间切到排版',
    scope: 'write',
    text: '0 Control+KeyK\n100 @layout\n230 Control+KeyK\n900 wait',
  },
  {
    id: 'studio-timeout',
    label: '等待短序列触发',
    scope: 'write',
    text: '0 Control+KeyK\n1000 wait',
  },
];
