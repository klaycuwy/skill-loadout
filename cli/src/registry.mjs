import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { TARGETS, WORKSPACES_FILENAME, WORKSPACES_VERSION } from './constants.mjs';
import {
  canonicalPath,
  cmpAscii,
  makeError,
  normalizePathForCompare,
  realpathSyncNative,
  writeFileAtomic,
} from './fs-utils.mjs';

// ---------------------------------------------------------------------------
// Workspace registry (<lib>/workspaces.json)
// ---------------------------------------------------------------------------

function getWorkspacesRegistryPath(libraryRoot) {
  return path.join(libraryRoot, WORKSPACES_FILENAME);
}

/**
 * Read `<lib>/workspaces.json`, skipping (and optionally pruning) paths that no longer exist.
 */
export function readWorkspaceRegistry(libraryRoot, { pruneWrite = true } = {}) {
  const regPath = getWorkspacesRegistryPath(libraryRoot);
  let raw;
  try {
    raw = fs.readFileSync(regPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: true, exists: false, path: regPath, workspaces: [], pruned: [] };
    }
    return {
      ok: false,
      error: makeError('IO_ERROR', `Failed to read ${regPath}: ${err.message}`, { path: regPath }),
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: makeError('INVALID_REGISTRY', `Malformed JSON in ${regPath}: ${err.message}`, { path: regPath }),
    };
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    parsed.version !== WORKSPACES_VERSION ||
    !Array.isArray(parsed.workspaces) ||
    !parsed.workspaces.every((x) => typeof x === 'string')
  ) {
    return {
      ok: false,
      error: makeError(
        'INVALID_REGISTRY',
        `Invalid schema in ${regPath}: expected { "version": ${WORKSPACES_VERSION}, "workspaces": string[] }`,
        { path: regPath }
      ),
    };
  }

  const kept = new Map();
  const pruned = [];
  let changed = false;

  for (const p of parsed.workspaces) {
    let real;
    try {
      const st = fs.statSync(p);
      if (!st.isDirectory()) {
        pruned.push(p);
        changed = true;
        continue;
      }
      real = realpathSyncNative(p);
    } catch {
      pruned.push(p);
      changed = true;
      continue;
    }
    const key = normalizePathForCompare(real);
    if (real !== p || kept.has(key)) {
      changed = true;
    }
    if (!kept.has(key)) {
      kept.set(key, real);
    }
  }

  const sorted = Array.from(kept.values()).sort(cmpAscii);
  if (
    !changed &&
    (sorted.length !== parsed.workspaces.length || sorted.some((v, idx) => v !== parsed.workspaces[idx]))
  ) {
    changed = true;
  }

  if (changed && pruneWrite) {
    try {
      writeFileAtomic(regPath, JSON.stringify({ version: WORKSPACES_VERSION, workspaces: sorted }, null, 2) + '\n');
    } catch {
      // best-effort prune rewrite
    }
  }

  return { ok: true, exists: true, path: regPath, workspaces: sorted, pruned };
}

export function registerWorkspace(libraryRoot, workspace, { checkOnly = false } = {}) {
  const regPath = getWorkspacesRegistryPath(libraryRoot);
  const realWs = canonicalPath(workspace);
  const existing = readWorkspaceRegistry(libraryRoot, { pruneWrite: false });
  if (!existing.ok) {
    return existing;
  }
  const byKey = new Map();
  for (const ws of existing.workspaces) {
    byKey.set(normalizePathForCompare(ws), ws);
  }
  const realKey = normalizePathForCompare(realWs);
  if (!byKey.has(realKey)) {
    byKey.set(realKey, realWs);
  }
  const sorted = Array.from(byKey.values()).sort(cmpAscii);

  const needsWrite =
    !existing.exists ||
    existing.pruned.length > 0 ||
    sorted.length !== existing.workspaces.length ||
    sorted.some((v, idx) => v !== existing.workspaces[idx]);

  if (needsWrite && !checkOnly) {
    fs.mkdirSync(libraryRoot, { recursive: true });
    writeFileAtomic(regPath, JSON.stringify({ version: WORKSPACES_VERSION, workspaces: sorted }, null, 2) + '\n');
  }
  return { ok: true, path: regPath, workspaces: sorted, needsWrite };
}

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest('hex');
}

export function sha256String(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

export function getTargetByDir(dir) {
  return TARGETS.find((t) => t.dir === dir) || null;
}
