import { getProfiles } from './client.js';

const TABS = [['all', '全部'], ['immediate', '立即'], ['waiting', '等待'], ['unusable', '不可用']];
const KIND_TEXT = { immediate: '立即触发', waiting: '需要等待', unusable: '当前场景不可用' };
const PAGE_SIZE = 80;
const esc = value => String(value).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 每个档案保留查询现场：关键词、场景、分类、页码、滚动位置与查到的版本。
const stores = new Map();
const storeFor = id => {
  if (!stores.has(id)) stores.set(id, { keyword: '', scope: 'write', tab: 'all', page: 1,
    unmatchedPage: 1, version: null, payload: null, head: null, scrollY: 0, unmatchedShown: false });
  return stores.get(id);
};

function rowHtml(row, scene) {
  const scopeClass = row.global ? 'scope-global' : row.scope === scene ? 'scope-scene' : 'scope-other';
  const scopeText = (row.global ? '全局·' : row.scope === scene ? '本场景·' : '其他场景·') + row.scopeLabel;
  const keys = row.sequence.map(s => '<kbd>' + esc(s) + '</kbd>').join('');
  const label = esc(row.actionLabel);
  return '<tr><td><div class="action-cell"><strong>' + label + '</strong><code class="action-id">' +
    esc(row.action) + '</code><span class="binding-id">' + esc(row.id) + '</span></div></td>' +
    '<td><span class="scope-badge ' + scopeClass + '">' + esc(scopeText) + '</span></td>' +
    '<td><span class="sequence">' + keys + '</span></td>' +
    '<td><div class="verdict-cell"><span class="verdict-badge kind-' + row.kind + '">' +
    KIND_TEXT[row.kind] + '</span><p class="verdict-note">' + esc(row.note) + '</p></div></td>' +
    '<td><button type="button" class="trial-row-btn" data-launch="' + esc(row.id) +
    '" aria-label="单独试按绑定 ' + esc(row.id) + '（' + label + '）">试按</button></td></tr>';
}

function tableHtml(rows, scene, tableId, pageKey, store) {
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  store[pageKey] = Math.min(Math.max(1, store[pageKey] || 1), pages);
  const page = store[pageKey];
  const slice = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const heads = ['动作/绑定', '范围', '组合', '判定', '试按']
    .map(h => '<th scope="col">' + h + '</th>').join('');
  const pagerButton = (key, target, text, disabled) =>
    '<button type="button" class="pager-btn" data-page="' + key + ':' + target + '"' +
    (disabled ? ' disabled' : '') + '>' + text + '</button>';
  return '<div class="table-scroll"><table id="' + tableId + '"><thead><tr>' + heads + '</tr></thead>' +
    '<tbody>' + slice.map(r => rowHtml(r, scene)).join('') + '</tbody></table></div>' +
    '<div class="pager">' + pagerButton(pageKey, page - 1, '上一页', page <= 1) +
    '<span class="pager-info">第' + page + '/' + pages + '页 · 共' + rows.length + '项 · 每页≤' + PAGE_SIZE + '行</span>' +
    pagerButton(pageKey, page + 1, '下一页', page >= pages) + '</div>';
}

export function renderQuery(context, mount) {
  const { api, active, openQueryTrial, signal } = context;
  const id = context.profile.id;
  const store = storeFor(id);
  let epoch = 0;
  let debounceTimer = 0;
  const rowMap = new Map();

  const scopeOptions = ['write', 'layout', 'present']
    .map(id => '<option value="' + id + '"' + (id === store.scope ? ' selected' : '') + '>' +
      ({ write: '撰写', layout: '排版', present: '演示' }[id]) + '</option>').join('');
  mount.innerHTML =
    '<section class="query-panel" id="action-query" data-query-ready="false" aria-labelledby="query-title">' +
    '<header class="section-heading"><h2 id="query-title">动作查找</h2>' +
    '<p>按动作名查找；同名绑定、全局/本场景与立即、等待、不可用三类判定分列，每行可单独试按。</p></header>' +
    '<div class="query-bar"><label class="field query-keyword-field"><span>动作名称</span>' +
    '<input type="search" id="query-keyword" maxlength="80" autocomplete="off" placeholder="如 保存草稿 / save-draft" aria-label="动作名称查询" value="' + esc(store.keyword) + '"></label>' +
    '<label class="field query-scope-field"><span>当前场景</span>' +
    '<select id="query-scope" aria-label="当前场景">' + scopeOptions + '</select></label>' +
    '<p class="query-status" id="query-status" role="status" aria-live="polite"></p></div>' +
    '<div class="query-banner-mount" id="query-banner"></div>' +
    '<div class="query-tabs" id="query-tabs" aria-label="结果分类"></div>' +
    '<div id="query-results"></div>' +
    '<details class="query-unmatched" id="query-unmatched"><summary>展开未匹配动作名的绑定（<span id="unmatched-count">0</span>）</summary>' +
    '<div id="query-unmatched-results"></div></details></section>';

  const root = mount.firstElementChild;
  const $ = selector => root.querySelector(selector);
  const keywordInput = $('#query-keyword');
  const scopeSelect = $('#query-scope');
  const statusLine = $('#query-status');
  const bannerMount = $('#query-banner');
  const tabsMount = $('#query-tabs');
  const resultsMount = $('#query-results');
  const unmatchedDetails = $('#query-unmatched');
  const unmatchedMount = $('#query-unmatched-results');
  const unmatchedCount = $('#unmatched-count');

  const markReady = () => {
    if (root.dataset.queryReady !== 'true') {
      root.dataset.queryReady = 'true';
      performance.mark('workbench:query:ready');
    }
  };

  function renderBanner() {
    const p = store.payload;
    bannerMount.innerHTML = p && store.head && store.head > p.version
      ? '<div class="notice warning query-new-version" role="status"><span>正式配置已发布 v' + store.head +
        '；当前为查到时的 v' + p.version + ' 结果，仍可试按/返回。</span>' +
        '<button type="button" class="primary" id="query-view-new">查看新版 v' + store.head + '</button></div>' : '';
  }

  function renderTabs() {
    const totals = store.payload?.totals;
    tabsMount.innerHTML = TABS.map(([key, label]) =>
      '<button type="button" class="query-tab" aria-pressed="' + (store.tab === key) +
      '" data-tab="' + key + '">' + label + ' ' + (totals?.[key] ?? 0) + '</button>').join('');
  }

  const launch = row => {
    store.scrollY = window.scrollY;
    openQueryTrial({ version: store.payload.version, scope: store.payload.scope, text: row.script,
      rowId: row.id, actionLabel: row.actionLabel });
  };

  function bindPaging(container, rerender) {
    container.addEventListener('click', event => {
      const launchButton = event.target.closest('[data-launch]');
      if (launchButton) {
        const row = rowMap.get(launchButton.dataset.launch);
        if (row) launch(row);
        return;
      }
      const pageButton = event.target.closest('[data-page]');
      if (pageButton && !pageButton.disabled) {
        const [key, value] = pageButton.dataset.page.split(':');
        store[key] = Number(value);
        rerender();
      }
    });
  }
  bindPaging(resultsMount, renderResults);
  bindPaging(unmatchedMount, renderUnmatched);

  function renderResults() {
    const p = store.payload;
    if (!p) return;
    renderTabs();
    const rows = store.tab === 'all' ? p.rows : p.rows.filter(r => r.kind === store.tab);
    statusLine.textContent = 'v' + p.version + ' · ' + p.sceneLabel + ' · 等待' + p.gap +
      'ms · 匹配' + p.totals.all + '（立即' + p.totals.immediate + ' / 等待' + p.totals.waiting +
      ' / 不可用' + p.totals.unusable + '）';
    resultsMount.innerHTML = rows.length
      ? tableHtml(rows, p.scope, 'query-detail-table', 'page', store)
      : '<p class="notice">该分类暂无绑定，可切换分类或场景，或展开未匹配结果。</p>';
  }

  function renderUnmatched() {
    const p = store.payload;
    unmatchedMount.innerHTML = p?.unmatched?.length
      ? tableHtml(p.unmatched, p.scope, 'query-unmatched-table', 'unmatchedPage', store) : '';
  }

  function renderAll() {
    rowMap.clear();
    for (const row of [...store.payload.rows, ...store.payload.unmatched]) rowMap.set(row.id, row);
    renderBanner();
    renderResults();
    unmatchedCount.textContent = String(store.payload.unmatched.length);
    unmatchedDetails.style.display = store.payload.unmatched.length ? '' : 'none';
    if (store.unmatchedShown && unmatchedDetails.open) renderUnmatched();
  }

  async function checkHead() {
    if (!active()) return;
    try {
      const profiles = await getProfiles(signal);
      if (!active()) return;
      store.head = profiles.find(p => p.id === id)?.head ?? null;
      renderBanner();
    } catch { /* 轮询失败不影响原结果 */ }
  }

  async function run() {
    const current = ++epoch;
    statusLine.textContent = '正在查询…';
    try {
      const body = { scope: store.scope, keyword: store.keyword };
      if (store.version) body.version = store.version;
      const payload = await api.query(body);
      if (!active() || current !== epoch) return; // 晚到的旧结果不得替换当前所见
      store.payload = payload;
      store.version = payload.version;
      store.page = store.unmatchedPage = 1;
      store.unmatchedShown = false;
      unmatchedDetails.open = false;
      renderAll();
      markReady();
      checkHead();
    } catch (error) {
      if (!active() || current !== epoch) return;
      markReady();
      statusLine.textContent = '';
      resultsMount.innerHTML = '<p class="notice error" role="alert">' + esc(error.message) + '</p>';
    }
  }

  tabsMount.addEventListener('click', event => {
    const tabButton = event.target.closest('[data-tab]');
    if (!tabButton) return;
    store.tab = tabButton.dataset.tab;
    store.page = 1;
    renderTabs();
    renderResults();
  });
  bannerMount.addEventListener('click', event => {
    if (event.target.closest('#query-view-new')) {
      store.version = null;
      store.tab = 'all';
      store.page = 1;
      run();
    }
  });
  keywordInput.addEventListener('input', () => {
    store.keyword = keywordInput.value;
    store.page = 1;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(run, 160);
  });
  scopeSelect.addEventListener('change', () => {
    store.scope = scopeSelect.value;
    store.page = 1;
    run();
  });
  unmatchedDetails.addEventListener('toggle', () => {
    if (unmatchedDetails.open) {
      store.unmatchedShown = true;
      renderUnmatched();
    }
  });
  const saveScroll = () => { store.scrollY = window.scrollY; };
  window.addEventListener('scroll', saveScroll, { passive: true });
  const headTimer = setInterval(checkHead, 3000);
  const onVisibility = () => { if (document.visibilityState === 'visible') checkHead(); };
  document.addEventListener('visibilitychange', onVisibility);
  signal?.addEventListener('abort', () => {
    clearInterval(headTimer);
    clearTimeout(debounceTimer);
    window.removeEventListener('scroll', saveScroll);
    document.removeEventListener('visibilitychange', onVisibility);
  });

  if (store.payload) {
    renderAll();
    markReady();
    checkHead();
    requestAnimationFrame(() => window.scrollTo(0, store.scrollY || 0));
  } else {
    run();
  }
}
