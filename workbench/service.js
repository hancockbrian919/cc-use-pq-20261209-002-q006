import { changesMatter, describeChanges, inspectDraft, MappingError } from '../mapping/bindings.js';
import { runTrial } from '../mapping/trial.js';
import { analyzeQuery, QueryError, QUERY_SCOPES } from '../mapping/query.js';
import { getCatalog, hasScope } from '../mapping/devices.js';
import { sampleTrials } from './fixtures.js';
import { WorkbenchError } from './ledger.js';

function readBase(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new WorkbenchError(400, 'base', '请选择正整数版本作为编辑基线');
  }
  return value;
}

function readNote(value) {
  const note = typeof value === 'string' ? value.trim() : '';
  if (!note || note.length > 200) {
    throw new WorkbenchError(400, 'note', '发布说明需包含 1 到 200 个字符');
  }
  return note;
}

export class Studio {
  constructor(ledger, clock = () => new Date()) {
    this.ledger = ledger;
    this.clock = clock;
  }

  home() {
    return this.ledger.list();
  }

  catalog() {
    return { ...getCatalog(), trials: structuredClone(sampleTrials) };
  }

  read(id, version) {
    return this.ledger.get(id, version);
  }

  history(id) {
    return this.ledger.history(id);
  }

  query(id, request) {
    const scope = request?.scope;
    if (!hasScope(scope) || scope === 'all' || !QUERY_SCOPES.includes(scope)) {
      throw new WorkbenchError(400, 'query-scope', '请选择撰写、排版或演示中的一个当前场景');
    }
    const version = request?.version === undefined ? undefined : readBase(request.version);
    const record = this.ledger.get(id, version);
    const keyword = typeof request?.keyword === 'string' ? request.keyword : '';
    try {
      const analysis = analyzeQuery(record.version.snapshot, scope, keyword);
      return { id, version: record.version.number, ...analysis };
    } catch (error) {
      if (error instanceof QueryError) throw new WorkbenchError(400, error.code, error.message);
      throw error;
    }
  }

  preview(id, request) {
    const base = readBase(request?.base);
    const original = this.ledger.get(id, base);
    const head = this.ledger.get(id).version.number;
    const audit = inspectDraft(request.draft);
    const changes = audit.blockers.length ? null : describeChanges(original.version.snapshot, audit.profile);
    return {
      base,
      head,
      stale: head !== base,
      changed: changes === null ? false : changesMatter(changes),
      compatible: audit.blockers.length === 0,
      changes,
      blockers: audit.blockers,
      warnings: audit.warnings,
    };
  }

  async publish(id, request) {
    const note = readNote(request?.note);
    const result = this.preview(id, request);
    if (result.stale) {
      throw new WorkbenchError(409, 'head-moved', '正式版本已移动，请核对编辑基线', {
        head: result.head,
        expected: result.base,
      });
    }
    if (!result.compatible) {
      throw new WorkbenchError(422, 'blocking', '请先处理阻塞问题', result.blockers);
    }
    if (!result.changed) throw new WorkbenchError(409, 'no-change', '正式配置没有变化');
    const { profile } = inspectDraft(request.draft);
    return this.ledger.publish(id, result.base, profile, note, this.clock);
  }

  trial(id, request) {
    const selected = this.ledger.get(id, request?.version === undefined ? undefined : readBase(request.version));
    let profile = selected.version.snapshot;
    if (request?.draft !== undefined) {
      if (request.version === undefined) {
        throw new WorkbenchError(400, 'trial-base', '试按编辑稿时请选择基线版本');
      }
      const audit = inspectDraft(request.draft);
      if (audit.blockers.length) {
        throw new WorkbenchError(422, 'blocking', '档案有阻塞问题，无法试按', audit.blockers);
      }
      profile = audit.profile;
    }
    try {
      return {
        id,
        version: selected.version.number,
        source: request?.draft === undefined ? 'published' : 'draft',
        ...runTrial(profile, request),
      };
    } catch (error) {
      if (error instanceof MappingError) throw new WorkbenchError(422, error.code, error.message);
      throw error;
    }
  }

  export(id, number) {
    const record = this.ledger.get(id, number);
    const { version } = record;
    return {
      schema: 1,
      id,
      version: version.number,
      parent: version.parent,
      label: record.label,
      published: version.timestamp,
      ...version.snapshot,
    };
  }
}
