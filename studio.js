import { resolve } from 'node:path';
import { buildRelease, ensureRelease } from './release/bundles.js';
import { Ledger } from './workbench/ledger.js';
import { Studio } from './workbench/service.js';
import { createWorkbench, listen } from './workbench/http.js';

const [command = 'serve', ...extra] = process.argv.slice(2);
const output = resolve('.build');
const state = resolve(process.env.STUDIO_STATE ?? '.studio/profiles.json');

async function serve() {
  const port = Number(process.env.PORT ?? '4173');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效');
  const [release, ledger] = await Promise.all([ensureRelease(output), Ledger.open(state)]);
  const server = await createWorkbench(new Studio(ledger), release);
  console.log('键盘工作流调校台 ' + await listen(server, port));
}

if (extra.length) throw new Error('命令不接受额外参数');

switch (command) {
  case 'serve':
    await serve();
    break;
  case 'build':
    console.log(JSON.stringify(await buildRelease(output), null, 2));
    break;
  case 'verify': {
    const { verify } = await import('./checks/acceptance.js');
    await verify();
    break;
  }
  case 'verify-query': {
    const { verifyQuery } = await import('./checks/query-acceptance.js');
    console.log(JSON.stringify(await verifyQuery(), null, 2));
    break;
  }
  default:
    throw new Error('可用命令为 serve、build 与 verify');
}
