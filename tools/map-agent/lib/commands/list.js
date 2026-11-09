import fs from 'node:fs';
import path from 'node:path';
import { fileExists, listDir, readTextIfExists } from '../kernel/fsStore.js';
import { checkMapId, sharedPaths, workPaths } from '../doc/paths.js';

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function readJson(file) {
  const text = readTextIfExists(file);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** @type {import('./_registry.js').Command} */
export default {
  name: 'list',
  summary: 'List the working copies under the work root and the published maps in the shared maps dir.',
  params: {},
  mutates: false,
  async run(ctx) {
    const work = [];
    for (const id of listDir(ctx.root).sort()) {
      if (!checkMapId(id).ok || !isDir(path.join(ctx.root, id))) continue;
      const paths = workPaths(ctx.root, id);
      if (!fileExists(paths.map)) continue;
      const meta = readJson(paths.meta);
      const map = readJson(paths.map);
      work.push({
        map: id,
        name: map && typeof map.name === 'string' ? map.name : null,
        rev: meta && Number.isInteger(meta.rev) ? meta.rev : null,
        compiled: Boolean(meta && meta.compiled),
        published: meta && meta.published ? { at: meta.published.at, rev: meta.published.rev, dir: meta.published.dir ?? null } : null,
      });
    }
    const workIds = new Set(work.map((w) => w.map));
    const shared = [];
    for (const id of listDir(ctx.shared).sort()) {
      if (!checkMapId(id).ok) continue;
      const files = sharedPaths(ctx.shared, id);
      if (!isDir(files.dir) || !fileExists(files.map)) continue;
      shared.push({
        map: id,
        server: fileExists(files.server),
        client: fileExists(files.client),
        territory: fileExists(files.territory),
        render: fileExists(files.render),
        workCopy: workIds.has(id),
      });
    }
    return { result: { root: ctx.root, shared: ctx.shared, work, published: shared } };
  },
};
