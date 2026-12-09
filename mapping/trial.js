import { allowedScope, getDevice, hasScope } from './devices.js';
import { buildIndex, MappingError, readStroke } from './bindings.js';

const isActiveScope = value => hasScope(value) && value !== 'all';

function prepareEvents(events, device) {
  if (!Array.isArray(events) || events.length > 180) {
    throw new MappingError('events', '试按可包含至多 180 个事件');
  }
  let previous = 0;
  return events.map(event => {
    if (!Number.isSafeInteger(event?.time) || event.time < previous || event.time > 86400000) {
      throw new MappingError('event-time', '试按时间须为非递减的毫秒数且在一天内');
    }
    previous = event.time;
    switch (event.type) {
      case 'key':
        if (event.repeat !== undefined && typeof event.repeat !== 'boolean') {
          throw new MappingError('repeat', '重复按键标志须为布尔值');
        }
        return { time: event.time, type: 'key', stroke: readStroke(event.stroke, device), repeat: event.repeat ?? false };
      case 'scope':
        if (!isActiveScope(event.scope)) throw new MappingError('event-scope', '试按需要明确的工作场景');
        return { time: event.time, type: 'scope', scope: event.scope };
      case 'wait':
      case 'cancel':
        return { time: event.time, type: event.type };
      default:
        throw new MappingError('event-type', '试按事件类型不受支持');
    }
  });
}

function activeIndex(profile, scope) {
  return buildIndex(profile.bindings.filter(binding => allowedScope(binding.scope, scope)));
}

export function runTrial(profile, selection) {
  const firstScope = selection?.scope;
  if (!isActiveScope(firstScope)) throw new MappingError('initial-scope', '请选择试按起始场景');
  const events = prepareEvents(selection.events, getDevice(profile.device));
  const report = { outcomes: [], pending: null, finalScope: firstScope, clock: 0 };
  let root = activeIndex(profile, firstScope);
  let node = root;
  let remembered = null;
  let path = [];
  let expires = null;

  function clear() {
    node = root;
    remembered = null;
    path = [];
    expires = null;
  }

  function emit(binding, time, reason) {
    report.outcomes.push({
      type: 'action',
      time,
      reason,
      binding: binding.id,
      action: binding.action,
      scope: report.finalScope,
      sequence: binding.sequence,
    });
  }

  function discard(time, reason) {
    if (path.length) {
      report.outcomes.push({ type: 'discard', time, reason, sequence: path, scope: report.finalScope });
    }
  }

  function advance(time) {
    if (expires !== null && expires <= time) {
      if (remembered) emit(remembered, expires, 'timeout');
      else discard(expires, 'timeout');
      clear();
    }
  }

  function processKey(event) {
    if (event.repeat) return;
    const { time, stroke } = event;
    let next = node.next.get(stroke);
    if (!next && path.length) {
      if (remembered) emit(remembered, time, 'different-key');
      else discard(time, 'different-key');
      clear();
      next = root.next.get(stroke);
    }
    if (!next) {
      report.outcomes.push({ type: 'unmatched', time, stroke, scope: report.finalScope });
      return;
    }
    node = next;
    path.push(stroke);
    if (node.entries.length) remembered = node.entries[0];
    if (node.next.size) {
      expires = time + profile.gap;
      return;
    }
    emit(remembered, time, 'complete');
    clear();
  }

  for (const event of events) {
    advance(event.time);
    report.clock = event.time;
    switch (event.type) {
      case 'scope':
        if (event.scope !== report.finalScope) {
          discard(event.time, 'scope');
          report.finalScope = event.scope;
          root = activeIndex(profile, event.scope);
          clear();
        }
        break;
      case 'cancel':
        discard(event.time, 'cancel');
        clear();
        break;
      case 'key':
        processKey(event);
        break;
    }
  }

  if (path.length) {
    report.pending = { sequence: path, expires, action: remembered?.action ?? null };
  }
  return report;
}
