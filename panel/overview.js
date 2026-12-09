import { button, heading, keySequence, localDate, node, table } from './dom.js';
import { renderQuery } from './query.js';

export async function renderOverview(context) {
  const { profile, api, openTrial, labels } = context;
  const history = await api.history();
  if (!context.active()) return;
  const { version } = profile;
  const links = node('div', { className: 'actions' },
    button('用此版本试按', () => openTrial(version.number)),
    node('a', { className: 'button-link', href: api.exportUrl(version.number), download: '' }, '导出配置'),
  );

  const queryMount = node('div', { id: 'query-mount' });
  const fullTable = table(
    ['动作', '生效场景', '物理键序列'],
    version.snapshot.bindings.map(binding => [
      labels.action(binding.action),
      labels.scope(binding.scope),
      keySequence(binding.sequence),
    ]),
  );
  fullTable.querySelector('table').id = 'full-config-table';
  const fullDetails = node('details', { className: 'full-config-details' },
    node('summary', {}, '全部绑定明细（' + version.snapshot.bindings.length + ' 项，展开查阅）'),
    version.snapshot.bindings.length ? fullTable : node('p', { className: 'notice' }, '此版本没有快捷绑定'),
  );

  const historyTable = table(
    ['版本', '发布时间', '说明', '配列', '导出'],
    history.map(record => [
      'v' + record.number,
      localDate(record.timestamp),
      record.note,
      labels.device(record.device),
      node('a', { href: api.exportUrl(record.number), download: '' }, '导出 v' + record.number),
    ]),
  );

  context.mount.replaceChildren(
    heading('当前正式配置', '组合等待 ' + version.snapshot.gap + ' 毫秒 · v' + version.number + ' 快照'),
    links,
    queryMount,
    heading('全部绑定明细'),
    fullDetails,
    heading('发布记录'),
    historyTable,
  );
  renderQuery(context, queryMount);
}
