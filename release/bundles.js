import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rollup } from 'rollup';

export const modes = ['full', 'split'];

const checksum = contents => createHash('sha256').update(contents).digest('hex');

// 生产构建压缩每个 chunk：线传输字节是 12 KiB 预算的计量对象，压缩是常规发布手段。
// terser 是构建期开发依赖；缺失时退回未压缩产物（HTTP gzip 仍会压缩传输）。
let terserModule;
async function loadTerser() {
  if (terserModule === undefined) {
    try {
      terserModule = await import('terser');
    } catch {
      terserModule = null;
    }
  }
  return terserModule;
}

function minifyChunks() {
  return {
    name: 'terser-minify',
    async renderChunk(code) {
      const terser = await loadTerser();
      if (!terser) return null;
      const result = await terser.minify(code, {
        module: true,
        ecma: 2022,
        compress: { passes: 2 },
        mangle: true,
        format: { ecma: 2022, comments: false },
      });
      if (result.error) throw result.error;
      return { code: result.code, map: null };
    },
  };
}

async function buildMode(mode, dir) {
  const bundle = await rollup({
    input: fileURLToPath(new URL('../panel/entry.js', import.meta.url)),
    plugins: [minifyChunks()],
  });
  try {
    const { output } = await bundle.write({
      dir,
      format: 'es',
      entryFileNames: 'entry.js',
      chunkFileNames: '[name]-[hash].js',
      inlineDynamicImports: mode === 'full',
    });
    return output.map(asset => ({
      file: asset.fileName,
      module: asset.type === 'chunk' && asset.facadeModuleId ? asset.facadeModuleId.split('/').at(-1) : null,
      kind: asset.isEntry ? 'entry' : asset.isDynamicEntry ? 'feature' : 'shared',
      bytes: Buffer.byteLength(asset.code ?? asset.source),
      sha256: checksum(asset.code ?? asset.source),
    })).sort((left, right) => left.file.localeCompare(right.file));
  } finally {
    await bundle.close();
  }
}

export async function buildRelease(destination) {
  const output = resolve(destination);
  const staging = output + '.build-' + randomUUID();
  await mkdir(staging, { recursive: true });
  const manifest = { schema: 1, bundles: {} };
  try {
    for (const mode of modes) {
      manifest.bundles[mode] = await buildMode(mode, join(staging, mode));
    }
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await rm(output, { recursive: true, force: true });
    await rename(staging, output);
    return manifest;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function openRelease(path) {
  const manifest = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8'));
  if (manifest.schema !== 1) throw new Error('发布清单版本不受支持');
  const files = new Map();
  for (const mode of modes) {
    const entries = manifest.bundles?.[mode];
    if (!Array.isArray(entries) || !entries.some(entry => entry.file === 'entry.js' && entry.kind === 'entry')) {
      throw new Error('发布清单缺少入口 ' + mode);
    }
    for (const asset of entries) {
      if (!/^[A-Za-z0-9_-]+\.js$/.test(asset.file)) throw new Error('发布清单的资源路径无效');
      const url = '/bundles/' + mode + '/' + asset.file;
      if (files.has(url)) throw new Error('发布清单含重复资源 ' + url);
      const contents = await readFile(join(path, mode, asset.file));
      if (contents.byteLength !== asset.bytes || checksum(contents) !== asset.sha256) {
        throw new Error('发布资源无法通过清单校验 ' + url);
      }
      files.set(url, {
        body: contents,
        gzip: gzipSync(contents, { level: 9 }),
        etag: '"' + asset.sha256 + '"',
        kind: asset.kind,
      });
    }
  }
  return {
    manifest,
    find: url => files.get(url),
  };
}

export async function ensureRelease(path) {
  try {
    await access(join(path, 'manifest.json'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await buildRelease(path);
  }
  return openRelease(path);
}
