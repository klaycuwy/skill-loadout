import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  AGENT_ID_SET,
  ALL_AGENT_IDS,
  EXIT_CODES,
  IS_WINDOWS,
  SKILL_NAME_RE,
  isReservedSkillName,
} from './constants.mjs';

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

export function cmpAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function expandHome(rawPath) {
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/') || rawPath.startsWith(`~${path.sep}`)) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

export const realpathSyncNative = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;

export function sleepSyncMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback busy wait if SharedArrayBuffer is unavailable
    }
  }
}

function isWinRetryableError(err) {
  return (
    IS_WINDOWS &&
    Boolean(err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES'))
  );
}

function withWinRetry(fn, maxAttempts = 5) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return fn();
    } catch (err) {
      if (!isWinRetryableError(err) || attempt >= maxAttempts) throw err;
      sleepSyncMs(25 * attempt);
    }
  }
}

export function renameSyncSafe(src, dst) {
  withWinRetry(() => fs.renameSync(src, dst));
}

/**
 * A file under `dirPath` that another program holds open, or null when none can be named. Windows
 * reports such a file only when it is touched itself, so each one is renamed to its own name, which
 * needs the same access as deleting it and changes nothing.
 */
function findBusyFile(dirPath) {
  let dirents;
  try {
    dirents = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const d of dirents) {
    const child = path.join(dirPath, d.name);
    if (d.isDirectory()) {
      const found = findBusyFile(child);
      if (found) return found;
    } else if (d.isFile()) {
      try {
        fs.renameSync(child, child);
      } catch (err) {
        if (err && err.code === 'EBUSY') return child;
      }
    }
  }
  return null;
}

/** Turn "EPERM: rename a folder" into an error that says which file to close. Others pass through. */
function explainBusy(err, dirPath) {
  if (!err || (err.code !== 'EBUSY' && !isWinRetryableError(err))) return err;
  const file = findBusyFile(dirPath);
  const what = file
    ? `${file} is open in another program`
    : `a file in ${dirPath} is open in another program, or a program uses it as its current folder`;
  const busy = new Error(`${what} (${err.code}). Nothing in this folder was changed; close that program and try again`);
  busy.code = 'FILE_IN_USE';
  return busy;
}

/**
 * Rename a skill folder. On Windows this fails as a whole, changing nothing, while any file inside
 * is open. That makes it the safe first step of every removal: deleting file by file would stop
 * halfway at the open one.
 */
export function renameDirSync(src, dst) {
  try {
    renameSyncSafe(src, dst);
  } catch (err) {
    throw explainBusy(err, src);
  }
}

/** IO_ERROR for a caught error, or FILE_IN_USE when another program is in the way. */
export function ioError(message, err, extra) {
  return makeError(err && err.code === 'FILE_IN_USE' ? 'FILE_IN_USE' : 'IO_ERROR', `${message}: ${err.message}`, extra);
}

export function unlinkSyncSafe(targetPath) {
  withWinRetry(() => {
    try {
      fs.unlinkSync(targetPath);
    } catch (err) {
      if (IS_WINDOWS && err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        try {
          fs.chmodSync(targetPath, 0o666);
        } catch {
          // ignore chmod error
        }
        try {
          fs.unlinkSync(targetPath);
          return;
        } catch {
          // Directory symlinks / junctions on Windows may require rmdirSync
          fs.rmdirSync(targetPath);
          return;
        }
      }
      throw err;
    }
  });
}

export function rmdirSyncSafe(dirPath) {
  withWinRetry(() => fs.rmdirSync(dirPath));
}

function clearReadOnlyRecursive(dirPath) {
  if (!IS_WINDOWS) return;
  let dirents;
  try {
    dirents = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of dirents) {
    const child = path.join(dirPath, d.name);
    let lst;
    try {
      lst = fs.lstatSync(child);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) continue;
    if (lst.isDirectory()) {
      clearReadOnlyRecursive(child);
    } else {
      try {
        fs.chmodSync(child, 0o666);
      } catch {
        // ignore
      }
    }
  }
}

export function rmDirBestEffort(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  } catch {
    clearReadOnlyRecursive(dirPath);
    try {
      fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
    } catch {
      // ignore cleanup failure
    }
  }
}

export function normalizePathForCompare(p, platform = process.platform) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  let norm = pathMod.normalize(p);
  const root = pathMod.parse(norm).root;
  if (norm !== root) {
    norm = norm.replace(/[\\/]+$/, '');
  }
  return platform === 'win32' ? norm.toLowerCase() : norm;
}

export function pathsEqual(a, b, platform = process.platform) {
  return normalizePathForCompare(a, platform) === normalizePathForCompare(b, platform);
}

/**
 * Resolve a path to its canonical form by calling realpathSync on the deepest
 * existing ancestor and joining the remaining segments.
 */
/**
 * While a read-only command runs, the same paths are resolved over and over (each library
 * skill once per target folder). Each realpath is several system calls, and slow on Windows,
 * so `withCanonicalCache` remembers the answers for the duration of one such command.
 */
let canonicalCache = null;
let libTreeCache = null;

export function withCanonicalCache(fn) {
  const outer = canonicalCache;
  const outerDirs = dirNamesCache;
  const outerTrees = libTreeCache;
  canonicalCache = outer || new Map();
  dirNamesCache = outerDirs || new Map();
  libTreeCache = outerTrees || new Map();
  try {
    return fn();
  } finally {
    canonicalCache = outer;
    dirNamesCache = outerDirs;
    libTreeCache = outerTrees;
  }
}

/** Per-command library tree cache active only inside `withCanonicalCache` (read-only commands). */
export function getLibTreeCache() {
  return libTreeCache;
}

export function canonicalPath(inputPath) {
  const abs = path.resolve(expandHome(inputPath));
  if (canonicalCache) {
    const hit = canonicalCache.get(abs);
    if (hit !== undefined) return hit;
    const resolved = canonicalPathUncached(abs);
    canonicalCache.set(abs, resolved);
    return resolved;
  }
  return canonicalPathUncached(abs);
}

/** Per-command memo of each target folder's entry names (null: the folder cannot be read). */
let dirNamesCache = null;

/**
 * True when `entryPath` is certainly absent: its folder, listed once per cached command, has no
 * such name. Outside a cached command, or when unsure, false (the caller then lstats as usual).
 */
export function knownMissing(entryPath) {
  if (!canonicalCache) return false;
  if (!dirNamesCache) dirNamesCache = new Map();
  const dir = path.dirname(entryPath);
  let names = dirNamesCache.get(dir);
  if (names === undefined) {
    try {
      names = new Set(fs.readdirSync(dir).map((n) => (IS_WINDOWS ? n.toLowerCase() : n)));
    } catch (err) {
      // A folder that does not exist holds nothing; any other failure: do not guess.
      names = err && err.code === 'ENOENT' ? new Set() : null;
    }
    dirNamesCache.set(dir, names);
  }
  if (names === null) return false;
  const base = path.basename(entryPath);
  return !names.has(IS_WINDOWS ? base.toLowerCase() : base);
}

function canonicalPathUncached(abs) {
  try {
    return realpathSyncNative(abs);
  } catch {
    const tail = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) {
        return abs;
      }
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        const realBase = realpathSyncNative(cur);
        return path.join(realBase, ...tail);
      } catch {
        // keep walking up
      }
    }
  }
}

export function isValidSkillName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 255) {
    return false;
  }
  if (name.includes('/') || name.includes('\\') || name.includes('..')) {
    return false;
  }
  return SKILL_NAME_RE.test(name) && !isReservedSkillName(name);
}

export function makeError(code, message, extra = {}) {
  const err = { code, message };
  if (extra.name !== undefined) err.name = extra.name;
  if (extra.path !== undefined) err.path = extra.path;
  return err;
}

export function resolveLibraryRoot(cliLibrary) {
  const raw = cliLibrary || process.env.ORCA_SKILL_LIBRARY || path.join(os.homedir(), '.orca-skill-library');
  return canonicalPath(raw);
}

export function resolveHomeDir() {
  return canonicalPath(process.env.ORCA_SKILL_HOME || os.homedir());
}

/**
 * Normalize an agent id list:
 * - if 'codex' is present, include 'antigravity' (Antigravity reads .agents/skills)
 * - deduplicate and sort in canonical order (claude, antigravity, codebuddy, codex)
 */
export function normalizeAgents(agentList) {
  const set = new Set();
  for (const id of agentList) {
    if (AGENT_ID_SET.has(id)) {
      set.add(id);
    }
  }
  if (set.has('codex')) {
    set.add('antigravity');
  }
  return ALL_AGENT_IDS.filter((id) => set.has(id));
}

/**
 * Resolve normalized agent set to project-level target directories.
 * Exactly one of .agents/skills or .agent/skills is returned when Antigravity is included.
 */
export function dirsForAgents(agentList) {
  const norm = normalizeAgents(agentList);
  const set = new Set(norm);
  const dirs = [];
  if (set.has('claude')) dirs.push('.claude/skills');
  if (set.has('codex')) {
    dirs.push('.agents/skills');
  } else if (set.has('antigravity')) {
    dirs.push('.agent/skills');
  }
  if (set.has('codebuddy')) dirs.push('.codebuddy/skills');
  return dirs;
}

export function parseAgentsFlag(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: makeError('USAGE_ERROR', '--agents requires a comma-separated list of agent ids') };
  }
  const parts = raw.split(',').map((s) => s.trim());
  if (parts.length === 0 || parts.every((p) => p.length === 0)) {
    return {
      ok: false,
      error: makeError(
        'USAGE_ERROR',
        `--agents requires at least one agent id (${ALL_AGENT_IDS.join(', ')}); use disable to remove all agents`
      ),
    };
  }
  const parsed = [];
  for (const part of parts) {
    if (!part) {
      return {
        ok: false,
        error: makeError('USAGE_ERROR', `Invalid --agents value "${raw}": empty agent id`),
      };
    }
    if (!AGENT_ID_SET.has(part)) {
      return {
        ok: false,
        error: makeError(
          'USAGE_ERROR',
          `Unknown agent "${part}" in --agents: expected one of ${ALL_AGENT_IDS.join(', ')}`
        ),
      };
    }
    parsed.push(part);
  }
  return { ok: true, agents: normalizeAgents(parsed) };
}

export function resolveWorkspaceDir(cliWorkspace) {
  const raw = cliWorkspace || process.cwd();
  const abs = path.resolve(expandHome(raw));
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: false, error: makeError('WORKSPACE_NOT_FOUND', `Workspace path does not exist: ${abs}`, { path: abs }), exitCode: EXIT_CODES.NOT_FOUND };
    }
    return { ok: false, error: makeError('WORKSPACE_ACCESS_ERROR', `Cannot access workspace ${abs}: ${err.message}`, { path: abs }), exitCode: EXIT_CODES.FAILURE };
  }
  if (!stat.isDirectory()) {
    return { ok: false, error: makeError('WORKSPACE_NOT_DIRECTORY', `Workspace path is not a directory: ${abs}`, { path: abs }), exitCode: EXIT_CODES.USAGE };
  }
  try {
    return { ok: true, workspace: realpathSyncNative(abs) };
  } catch (err) {
    return { ok: false, error: makeError('WORKSPACE_ACCESS_ERROR', `Cannot resolve workspace ${abs}: ${err.message}`, { path: abs }), exitCode: EXIT_CODES.FAILURE };
  }
}

export function writeFileAtomic(filePath, content, mode) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${base}.tmp.${process.pid}.${rand}`);
  try {
    const opts = mode !== undefined ? { encoding: 'utf8', mode } : { encoding: 'utf8' };
    fs.writeFileSync(tmpPath, content, opts);
    renameSyncSafe(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) unlinkSyncSafe(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

/**
 * `.git` at any depth, as a folder (a clone) or a file (a submodule or linked worktree). It is
 * never part of a skill: copying it wastes space and would nest one repository in another.
 */
export function isGitMetadataEntry(name) {
  return name.toLowerCase() === '.git';
}

export function toPosixPath(p) {
  return p.split(path.sep).join('/');
}

export function formatTimestamp(date = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}
