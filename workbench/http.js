import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { documentFor } from '../panel/document.js';
import { modes } from '../release/bundles.js';
import { WorkbenchError } from './ledger.js';

const MAX_BODY = 256 * 1024;

function respond(reply, status, body, headers) {
  reply.writeHead(status, {
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  });
  reply.end(body);
}

function json(reply, status, payload, extra = {}) {
  respond(reply, status, JSON.stringify(payload), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extra,
  });
}

function requiredMethod(request, method) {
  if (request.method !== method) {
    throw new WorkbenchError(405, 'method', '请求方法不受支持', { allow: method });
  }
}

function versionFrom(url) {
  const values = url.searchParams.getAll('version');
  if (!values.length) return undefined;
  const value = Number(values[0]);
  if (values.length !== 1 || !/^[1-9][0-9]*$/.test(values[0]) || !Number.isSafeInteger(value)) {
    throw new WorkbenchError(400, 'version', '版本须为正整数');
  }
  return value;
}

async function bodyFrom(request) {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new WorkbenchError(415, 'media-type', '请求需要 JSON 内容');
  const declared = Number(request.headers['content-length']);
  if (declared > MAX_BODY) throw new WorkbenchError(413, 'body-limit', '请求超过档案大小限制');
  const chunks = [];
  let bytes = 0;
  let overflow = false;
  for await (const chunk of request) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BODY) {
      overflow = true;
    } else {
      chunks.push(chunk);
    }
  }
  if (overflow) throw new WorkbenchError(413, 'body-limit', '请求超过档案大小限制');
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('object required');
    return value;
  } catch {
    throw new WorkbenchError(400, 'json', '请输入有效的 JSON 对象');
  }
}

async function profileRoute(studio, request, reply, url, id, operation) {
  switch (operation) {
    case undefined:
      requiredMethod(request, 'GET');
      return json(reply, 200, studio.read(id, versionFrom(url)));
    case 'history':
      requiredMethod(request, 'GET');
      return json(reply, 200, studio.history(id));
    case 'query':
      requiredMethod(request, 'POST');
      return json(reply, 200, studio.query(id, await bodyFrom(request)));
    case 'export': {
      requiredMethod(request, 'GET');
      const record = studio.export(id, versionFrom(url));
      return json(reply, 200, record, {
        'Content-Disposition': 'attachment; filename="' + id + '-v' + record.version + '.json"',
      });
    }
    case 'preview':
      requiredMethod(request, 'POST');
      return json(reply, 200, studio.preview(id, await bodyFrom(request)));
    case 'publish':
      requiredMethod(request, 'POST');
      return json(reply, 201, await studio.publish(id, await bodyFrom(request)));
    case 'trial':
      requiredMethod(request, 'POST');
      return json(reply, 200, studio.trial(id, await bodyFrom(request)));
    default:
      throw new WorkbenchError(404, 'route', '此路径不存在');
  }
}

export async function createWorkbench(studio, release, log = console) {
  const stylesheet = await readFile(new URL('../panel/studio.css', import.meta.url));
  return createServer(async (request, reply) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const path = url.pathname;
      if (path === '/') {
        requiredMethod(request, 'GET');
        const mode = url.searchParams.get('delivery') ?? 'split';
        if (!modes.includes(mode)) throw new WorkbenchError(400, 'delivery', '发布方式须为 full 或 split');
        return respond(reply, 200, documentFor(mode), {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
      }
      if (path === '/studio.css') {
        requiredMethod(request, 'GET');
        return respond(reply, 200, stylesheet, {
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': 'public, max-age=0, must-revalidate',
        });
      }
      const asset = release.find(path);
      if (asset) {
        requiredMethod(request, 'GET');
        const acceptsGzip = /\bgzip\b/.test(request.headers['accept-encoding'] ?? '');
        const body = acceptsGzip && asset.gzip ? asset.gzip : asset.body;
        const headers = {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': asset.kind === 'entry' ? 'no-cache' : 'public, max-age=31536000, immutable',
          'ETag': asset.etag,
          ...(body === asset.gzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
        };
        if (request.headers['if-none-match'] === asset.etag) return respond(reply, 304, '', headers);
        return respond(reply, 200, body, headers);
      }
      if (path === '/api/catalog') {
        requiredMethod(request, 'GET');
        return json(reply, 200, studio.catalog());
      }
      if (path === '/api/profiles') {
        requiredMethod(request, 'GET');
        return json(reply, 200, studio.home());
      }
      const profile = path.match(/^\/api\/profiles\/([a-z][a-z0-9-]*)(?:\/([a-z]+))?$/);
      if (profile) return await profileRoute(studio, request, reply, url, profile[1], profile[2]);
      throw new WorkbenchError(404, 'route', '此路径不存在');
    } catch (error) {
      if (reply.destroyed) return;
      if (error instanceof WorkbenchError) {
        const extra = error.status === 405 ? { Allow: error.details.allow } : {};
        return json(reply, error.status, { code: error.code, message: error.message, details: error.details }, extra);
      }
      log.error(error);
      return json(reply, 500, { code: 'internal', message: '工作台未能完成操作' });
    }
  });
}

export async function listen(server, port) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return 'http://127.0.0.1:' + server.address().port;
}

export const close = server => new Promise((resolve, reject) => {
  server.close(error => error ? reject(error) : resolve());
});
