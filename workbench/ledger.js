import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { inspectDraft } from '../mapping/bindings.js';
import { initialProfiles } from './fixtures.js';

export class WorkbenchError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const unknownProfile = () => new WorkbenchError(404, 'profile', '档案不存在');
const unknownVersion = () => new WorkbenchError(404, 'version', '正式版本不存在');
const copy = value => structuredClone(value);

function seed() {
  return {
    schema: 1,
    profiles: initialProfiles.map(record => ({
      id: record.id,
      label: record.label,
      versions: [{
        number: 1,
        parent: null,
        timestamp: '2026-12-08T08:00:00.000Z',
        note: '初始档案',
        snapshot: copy(record.profile),
      }],
    })),
  };
}

function validVersion(version, index) {
  return version?.number === index + 1 &&
    version.parent === (index === 0 ? null : index) &&
    typeof version.note === 'string' &&
    Number.isFinite(Date.parse(version.timestamp)) &&
    inspectDraft(version.snapshot).blockers.length === 0;
}

function validateLedger(data) {
  if (data?.schema !== 1 || !Array.isArray(data.profiles) || !data.profiles.length) {
    throw new Error('档案数据不可读取或版本不受支持');
  }
  const ids = new Set();
  for (const record of data.profiles) {
    if (typeof record?.id !== 'string' || typeof record.label !== 'string' || ids.has(record.id) ||
        !Array.isArray(record.versions) || !record.versions.length || !record.versions.every(validVersion)) {
      throw new Error('档案历史不完整');
    }
    ids.add(record.id);
  }
}

export async function persistLedger(path, data) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(data) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export class Ledger {
  #state;
  #queue = Promise.resolve();

  constructor(state, save) {
    this.#state = state;
    this.save = save;
  }

  static async open(path, persist = persistLedger) {
    let data;
    try {
      data = JSON.parse(await readFile(path, 'utf8'));
      validateLedger(data);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      data = seed();
      await persist(path, data);
    }
    return new Ledger(data, state => persist(path, state));
  }

  #record(state, id) {
    const record = state.profiles.find(item => item.id === id);
    if (!record) throw unknownProfile();
    return record;
  }

  list() {
    return this.#state.profiles.map(({ id, label, versions }) => {
      const head = versions.at(-1);
      return { id, label, head: head.number, device: head.snapshot.device, count: head.snapshot.bindings.length };
    });
  }

  get(id, number) {
    const record = this.#record(this.#state, id);
    const version = number === undefined ? record.versions.at(-1) : record.versions.find(item => item.number === number);
    if (!version) throw unknownVersion();
    return copy({ id, label: record.label, version });
  }

  history(id) {
    return this.#record(this.#state, id).versions.slice().reverse().map(version => ({
      number: version.number,
      parent: version.parent,
      timestamp: version.timestamp,
      note: version.note,
      count: version.snapshot.bindings.length,
      device: version.snapshot.device,
    }));
  }

  publish(id, expected, snapshot, note, clock) {
    const publication = this.#queue.then(async () => {
      const state = copy(this.#state);
      const record = this.#record(state, id);
      const head = record.versions.at(-1);
      if (head.number !== expected) {
        throw new WorkbenchError(409, 'head-moved', '正式版本已移动，请核对编辑基线', { expected, head: head.number });
      }
      const version = {
        number: head.number + 1,
        parent: head.number,
        timestamp: clock().toISOString(),
        note,
        snapshot: copy(snapshot),
      };
      record.versions.push(version);
      await this.save(state);
      this.#state = state;
      return copy({ id, label: record.label, version });
    });
    this.#queue = publication.catch(() => {});
    return publication;
  }
}
