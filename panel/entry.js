import { clientFor, getCatalog, getProfiles } from './client.js';
import { button, node, reportError } from './dom.js';
import { renderOverview } from './overview.js';

const views = {
  overview: async () => ({ render: renderOverview }),
  editor: () => import('./editor.js'),
  trial: () => import('./trial-view.js'),
};

const sidebar = document.querySelector('#profiles');
const title = document.querySelector('#profile-title');
const subtitle = document.querySelector('#profile-subtitle');
const status = document.querySelector('#status');
const navigation = document.querySelector('#navigation');
const mount = document.querySelector('#view');
const drafts = new Map();
let controller;
let catalog;
let currentId;
let currentView = 'overview';
let trialVersion;
let trialDraft = false;
let trialIntent = null;

function labelFor(list, id) {
  return list.find(value => value.id === id)?.label ?? id;
}

function renderSidebar(profiles) {
  sidebar.replaceChildren(...profiles.map(profile => {
    const choose = button(profile.label, () => {
      currentId = profile.id;
      trialVersion = undefined;
      trialDraft = false;
      trialIntent = null;
      show('overview');
    }, 'profile-choice');
    choose.setAttribute('aria-current', String(profile.id === currentId));
    choose.append(node('span', {}, 'v' + profile.head + ' · ' + profile.count + ' 项绑定'));
    return choose;
  }));
}

function openTrial(version, draft = false) {
  trialVersion = version;
  trialDraft = draft;
  trialIntent = null;
  return show('trial');
}

// A query result row carries the scene and official version captured at query
// time; the trial view pins both and replays that binding's event script.
function openQueryTrial(intent) {
  trialIntent = intent;
  trialVersion = intent.version;
  trialDraft = false;
  return show('trial');
}

function backToQuery() {
  trialIntent = null;
  trialVersion = undefined;
  trialDraft = false;
  return show('overview');
}

async function show(view) {
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  currentView = view;
  const active = () => !signal.aborted;
  const api = clientFor(currentId, signal);
  const id = currentId;
  status.textContent = '正在加载';
  mount.replaceChildren();
  for (const item of navigation.querySelectorAll('button')) {
    item.setAttribute('aria-pressed', String(item.dataset.view === view));
  }
  try {
    const [profiles, profile, module] = await Promise.all([
      getProfiles(signal),
      api.read(),
      views[view](),
    ]);
    if (!active()) return;
    title.textContent = profile.label;
    subtitle.textContent = 'v' + profile.version.number + ' · ' + labelFor(catalog.devices, profile.version.snapshot.device);
    renderSidebar(profiles);
    const viewContext = {
      mount,
      api,
      catalog,
      profile,
      active,
      signal,
      draft: drafts.get(id),
      draftTrial: trialDraft,
      trialVersion,
      intent: trialIntent,
      labels: {
        action: action => labelFor(catalog.actions, action),
        scope: scope => labelFor(catalog.scopes, scope),
        device: device => labelFor(catalog.devices, device),
      },
      saveDraft: draft => drafts.set(id, draft),
      forgetDraft: () => drafts.delete(id),
      openTrial,
      openQueryTrial,
      backToQuery,
      published: () => show('overview'),
    };
    await module.render(viewContext);
    if (!active()) return;
    status.textContent = '';
    mount.dataset.view = view;
    performance.mark('workbench:' + view + ':ready');
  } catch (error) {
    if (!active()) return;
    status.textContent = '';
    reportError(mount, error);
  }
}

navigation.addEventListener('click', event => {
  const view = event.target.closest('button')?.dataset.view;
  if (view && currentId && view !== currentView) {
    trialVersion = undefined;
    trialDraft = false;
    trialIntent = null;
    show(view);
  }
});

try {
  const [masterCatalog, profiles] = await Promise.all([getCatalog(), getProfiles()]);
  catalog = masterCatalog;
  const requested = new URLSearchParams(window.location.search).get('profile');
  currentId = profiles.some(profile => profile.id === requested) ? requested : profiles[0]?.id;
  if (currentId) await show('overview');
  else status.textContent = '没有可用档案';
} catch (error) {
  reportError(mount, error);
}
