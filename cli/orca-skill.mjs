#!/usr/bin/env node
// GENERATED FILE — DO NOT EDIT DIRECTLY.
// Built from cli/src/ by `node scripts/bundle-cli.mjs`.
/**
 * orca-skill: Server-side CLI to manage workspace skill symlinks across
 * Claude Code, Codex, Antigravity, and CodeBuddy from a shared library.
 *
 * Zero external dependencies — Node.js built-ins only (Node 20+, same minimum as the install
 * scripts and the plugin check).
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

// The bundle gets the version of plugin/orca-plugin.json (scripts/bundle-cli.mjs): that file is the
// only place a release changes it. This value is what running cli/src directly reports.
export const CLI_VERSION = '1.3.5';
export const RECORD_FILENAME = '.orca-skills.json';
export const RECORD_VERSION = 2;
export const SKILL_FILENAME = 'SKILL.md';
export const MIRROR_MARKER_FILENAME = '.orca-skill-managed.json';
export const MIRROR_MARKER_VERSION = 1;
export const META_FILENAME = 'meta.json';
export const META_VERSION = 1;
export const WORKSPACES_FILENAME = 'workspaces.json';
export const WORKSPACES_VERSION = 1;
/** Held while a command changes the library or a workspace; see lock.mjs. */
const LOCK_FILENAME = '.orca-skill.lock';
export const TRASH_DIRNAME = '.trash';
export const TRASH_META_DIRNAME = '.meta';
export const TRASH_META_VERSION = 1;

export const MAX_TAG_LENGTH = 32;
export const MAX_TAGS_PER_SKILL = 20;
const TAG_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/;

export const IMPORT_MAX_FILES = 2000;
export const IMPORT_MAX_BYTES = 50 * 1024 * 1024; // 50 MiB

export const GIT_EXCLUDE_BEGIN = '# >>> orca-skill (managed)';
export const GIT_EXCLUDE_END = '# <<< orca-skill (managed)';

/**
 * Canonical agent definitions (ordered).
 */
export const AGENTS = Object.freeze([
  Object.freeze({ id: 'claude', label: 'Claude', dirs: Object.freeze(['.claude/skills']) }),
  Object.freeze({ id: 'antigravity', label: 'Antigravity', dirs: Object.freeze(['.agent/skills', '.agents/skills']) }),
  Object.freeze({ id: 'codebuddy', label: 'CodeBuddy', dirs: Object.freeze(['.codebuddy/skills']) }),
  Object.freeze({ id: 'codex', label: 'Codex', dirs: Object.freeze(['.agents/skills']) }),
]);

export const ALL_AGENT_IDS = Object.freeze(AGENTS.map((a) => a.id));
const AGENT_ID_SET = new Set(ALL_AGENT_IDS);

const IS_WINDOWS = process.platform === 'win32';
// Probe the workspace host without running programs from its PATH. Shared
// .agents/skills and the Gemini home alone do not identify an installation.
function installedAgents() {
  const home = resolveHomeDir();
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extensions = IS_WINDOWS ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  return ALL_AGENT_IDS.filter((id) => {
    const configs = id === 'antigravity' ? ['.gemini/config/skills', '.gemini/antigravity'] : ['.' + id];
    if (configs.some((dir) => {
      try {
        return fs.statSync(path.join(home, dir)).isDirectory();
      } catch {
        return false;
      }
    })) return true;

    const command = id === 'antigravity' ? 'agy' : id;
    return dirs.some((dir) => extensions.some((ext) => {
      const file = path.join(dir.replace(/^"|"$/g, ''), command + ext);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    }));
  });
}

const DEFAULT_LINK_MODE =
  IS_WINDOWS || process.env.ORCA_SKILL_LINK_MODE === 'mirror' ? 'mirror' : 'symlink';

/**
 * Single editable table of target project-level skill directories.
 * mode: 'symlink' creates a directory symlink; 'mirror' creates a real directory
 * holding independent copies of the files and an ownership marker.
 * On Windows, all targets default to 'mirror' so no Administrator / Developer Mode
 * symlink privilege is required.
 */
export const TARGETS = Object.freeze([
  Object.freeze({ id: 'claude', dir: '.claude/skills', mode: DEFAULT_LINK_MODE, agents: Object.freeze(['Claude Code']) }),
  Object.freeze({ id: 'agents', dir: '.agents/skills', mode: 'mirror', agents: Object.freeze(['Codex', 'Antigravity']) }),
  Object.freeze({ id: 'agent', dir: '.agent/skills', mode: 'mirror', agents: Object.freeze(['Antigravity']) }),
  Object.freeze({ id: 'codebuddy', dir: '.codebuddy/skills', mode: DEFAULT_LINK_MODE, agents: Object.freeze(['CodeBuddy']) }),
]);

/**
 * User-level global skill directories (under ORCA_SKILL_HOME || os.homedir()).
 */
export const GLOBAL_TARGETS = Object.freeze([
  Object.freeze({ id: 'claude', key: '~/.claude/skills', relDir: '.claude/skills', mode: DEFAULT_LINK_MODE, agents: Object.freeze(['Claude Code']) }),
  Object.freeze({ id: 'codebuddy', key: '~/.codebuddy/skills', relDir: '.codebuddy/skills', mode: DEFAULT_LINK_MODE, agents: Object.freeze(['CodeBuddy']) }),
  Object.freeze({ id: 'agents', key: '~/.agents/skills', relDir: '.agents/skills', mode: 'mirror', agents: Object.freeze(['Codex', 'Antigravity']) }),
]);
// A category still covers the original three targets. A local import adds only
// its actual folders, including private agent locations outside that set.
const ALL_GLOBAL_TARGETS = [
  ...GLOBAL_TARGETS,
  ...[
    ['codex', '.codex/skills', 'Codex'],
    ['gemini', '.gemini/config/skills', 'Antigravity'],
    ['antigravity', '.gemini/antigravity/skills', 'Antigravity'],
  ].map(([id, relDir, agent]) => ({ id, relDir, key: '~/' + relDir, mode: 'mirror', agents: [agent] })),
];

function globalTargetsFor(meta, name) {
  // Turned off covers the imported links too. Their ids stay recorded, so that `on` restores them.
  if (isSkillGlobalOff(meta, name)) return [];
  const ids = meta.skills[name]?.globalTargets;
  const category = isSkillGlobal(meta, name);
  return ALL_GLOBAL_TARGETS.filter((t) =>
    (category && GLOBAL_TARGETS.includes(t)) || (Array.isArray(ids) && ids.includes(t.id))
  );
}


export const EXIT_CODES = Object.freeze({
  OK: 0,
  USAGE: 1,
  PARTIAL: 2,
  NOT_FOUND: 3,
  FAILURE: 4,
});

const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Names that pass SKILL_NAME_RE but must still be refused as skill names.
 *
 * - Object.prototype members (`constructor`, `toString`, `valueOf`, ...): skill names are used as
 *   keys of plain objects (.orca-skills.json `enabled`, meta.json `skills`). A skill called
 *   `toString` made `enabled[name]` return a function, so `list` failed in every workspace and the
 *   panel could not even show the skill to delete it (v1.0.0 review D6).
 * - Windows device names (CON, NUL, COM1, ...; also `CON.txt`): Win32 opens the device instead of
 *   a folder, so import/enable/sync break on Windows workspaces.
 * - A trailing `.`: Windows silently drops it, so `foo.` and `foo` would be the same folder.
 *
 * Keep in sync with plugin/src/skills.ts and scripts/sync-*.mjs.
 */
const OBJECT_PROTOTYPE_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype));
const WINDOWS_DEVICE_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function isReservedSkillName(name) {
  if (OBJECT_PROTOTYPE_KEYS.has(name)) return true;
  if (name.endsWith('.')) return true;
  return WINDOWS_DEVICE_NAME_RE.test(name.split('.')[0]);
}

const NONCE_RE = /^[A-Za-z0-9._-]+$/;

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function cmpAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function expandHome(rawPath) {
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/') || rawPath.startsWith(`~${path.sep}`)) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

const realpathSyncNative = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;

function sleepSyncMs(ms) {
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

function renameSyncSafe(src, dst) {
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
function renameDirSync(src, dst) {
  try {
    renameSyncSafe(src, dst);
  } catch (err) {
    throw explainBusy(err, src);
  }
}

/** IO_ERROR for a caught error, or FILE_IN_USE when another program is in the way. */
function ioError(message, err, extra) {
  return makeError(err && err.code === 'FILE_IN_USE' ? 'FILE_IN_USE' : 'IO_ERROR', `${message}: ${err.message}`, extra);
}

function unlinkSyncSafe(targetPath) {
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

function rmdirSyncSafe(dirPath) {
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

function rmDirBestEffort(dirPath) {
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
function getLibTreeCache() {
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
function knownMissing(entryPath) {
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

function makeError(code, message, extra = {}) {
  const err = { code, message };
  if (extra.name !== undefined) err.name = extra.name;
  if (extra.path !== undefined) err.path = extra.path;
  return err;
}

function resolveLibraryRoot(cliLibrary) {
  const raw = cliLibrary || process.env.ORCA_SKILL_LIBRARY || path.join(os.homedir(), '.orca-skill-library');
  return canonicalPath(raw);
}

function resolveHomeDir() {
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

function parseAgentsFlag(raw) {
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

function resolveWorkspaceDir(cliWorkspace) {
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

function writeFileAtomic(filePath, content, mode) {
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
function isGitMetadataEntry(name) {
  return name.toLowerCase() === '.git';
}

function toPosixPath(p) {
  return p.split(path.sep).join('/');
}

function formatTimestamp(date = new Date()) {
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

// ---------------------------------------------------------------------------
// One lock per library, held while a command changes anything
//
// Every change is read-modify-write on shared files (.orca-skills.json, meta.json,
// workspaces.json, git's info/exclude) plus the folders they describe. Two processes doing that at
// the same time dropped each other's updates. A single lock instead of one per file means there is
// no lock order to get wrong, hence no deadlock.
//
// The lock is a file created with O_EXCL (`wx`), which is atomic on Linux, macOS and Windows and
// needs no native module. Read-only commands and downloads never take it.
// ---------------------------------------------------------------------------

/** Set by a process that holds the lock for the CLI processes it starts (scripts/sync-*.mjs). */
export const LOCK_TOKEN_ENV = 'ORCA_SKILL_LOCK_TOKEN';
const LOCK_TIMEOUT_MS = 10_000;
/** A recorded owner this old is not trusted even if its pid exists: pids are reused. */
const LOCK_MAX_AGE_MS = 10 * 60_000;
/** The file is created first and filled right after; empty for longer means its owner died. */
const LOCK_UNREADABLE_GRACE_MS = 10_000;

/** Lock held by this process: { path, token, depth }. Commands call each other, so it nests. */
let heldLock = null;

function lockTimeoutMs() {
  const raw = Number(process.env.ORCA_SKILL_LOCK_TIMEOUT_MS);
  return process.env.ORCA_SKILL_LOCK_TIMEOUT_MS && Number.isFinite(raw) && raw >= 0 ? raw : LOCK_TIMEOUT_MS;
}

function readLock(lockPath) {
  try {
    const { mtimeMs } = fs.statSync(lockPath);
    let owner = null;
    try {
      const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (parsed && typeof parsed.token === 'string') owner = parsed;
    } catch {
      // being written right now, or left half-written
    }
    return { exists: true, mtimeMs, owner };
  } catch {
    return { exists: false };
  }
}

function isStaleLock({ mtimeMs, owner }) {
  if (!owner) return Date.now() - mtimeMs > LOCK_UNREADABLE_GRACE_MS;
  if (owner.released === true) return true;
  if (!(Date.now() - owner.at < LOCK_MAX_AGE_MS)) return true;
  // Pids mean nothing on another machine that shares the library over a network drive.
  if (owner.host !== os.hostname()) return false;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (err) {
    return Boolean(err && err.code === 'ESRCH');
  }
}

/**
 * Remove a lock whose owner is gone. Several waiters find it at the same moment; without a second
 * lock around "check again, then delete", a slow one would delete the lock a faster one has just
 * taken, and two processes would run at once.
 */
function breakStaleLock(lockPath) {
  const breakPath = `${lockPath}.break`;
  try {
    fs.closeSync(fs.openSync(breakPath, 'wx'));
  } catch {
    const other = readLock(breakPath);
    if (other.exists && Date.now() - other.mtimeMs > LOCK_UNREADABLE_GRACE_MS) {
      try {
        unlinkSyncSafe(breakPath);
      } catch {
        // someone else removed it
      }
    }
    return;
  }
  try {
    const current = readLock(lockPath);
    if (current.exists && isStaleLock(current)) unlinkSyncSafe(lockPath);
  } catch {
    // try again on the next round
  } finally {
    try {
      unlinkSyncSafe(breakPath);
    } catch {
      // removed after the grace period by the next waiter
    }
  }
}

/** Where the lock goes when the library folder is missing or read-only: still one per library. */
function fallbackLockPath(libraryRoot) {
  const key = crypto.createHash('sha256').update(canonicalPath(libraryRoot)).digest('hex').slice(0, 16);
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
  return path.join(os.tmpdir(), `orca-skill-${uid}-${key}.lock`);
}

/** Returns 'taken', 'busy' or 'unusable' (this location cannot hold a lock file). */
function tryCreateLock(lockPath, token) {
  let fd;
  try {
    fd = fs.openSync(lockPath, 'wx');
  } catch (err) {
    if (err && err.code === 'EEXIST') return 'busy';
    // Windows also answers EPERM/EACCES for a moment while the previous lock is being deleted.
    if (IS_WINDOWS && err && (err.code === 'EPERM' || err.code === 'EACCES')) return 'denied';
    return 'unusable';
  }
  try {
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname(), token, at: Date.now() }));
    fs.closeSync(fd);
    return 'taken';
  } catch {
    try {
      fs.closeSync(fd);
    } catch {
      // already closed
    }
    try {
      unlinkSyncSafe(lockPath);
    } catch {
      // expires as an unreadable lock
    }
    return 'unusable';
  }
}

/** Take the library lock; false when it stayed busy for `timeoutMs`. Pair with releaseLibraryLock. */
export function acquireLibraryLock(libraryRoot, timeoutMs = lockTimeoutMs()) {
  if (heldLock) {
    heldLock.depth += 1;
    return true;
  }
  let lockPath = path.join(libraryRoot, LOCK_FILENAME);
  const inherited = process.env[LOCK_TOKEN_ENV];
  if (inherited && readLock(lockPath).owner?.token === inherited) {
    // The parent process holds the lock and waits for us: waiting for it would be a deadlock.
    heldLock = { path: null, token: inherited, depth: 1 };
    return true;
  }

  const token = crypto.randomBytes(12).toString('hex');
  const startedAt = Date.now();
  let deniedSince = null;
  for (;;) {
    let state = tryCreateLock(lockPath, token);
    if (state === 'taken') {
      heldLock = { path: lockPath, token, depth: 1 };
      return true;
    }
    if (state === 'denied') {
      deniedSince ??= Date.now();
      // Not a deletion in progress: the folder really is read-only.
      if (Date.now() - deniedSince > 1000 && !readLock(lockPath).exists) state = 'unusable';
    } else {
      deniedSince = null;
    }
    if (state === 'unusable') {
      const fallback = fallbackLockPath(libraryRoot);
      if (lockPath === fallback) return false;
      lockPath = fallback;
      continue;
    }
    const current = readLock(lockPath);
    if (current.exists && isStaleLock(current)) breakStaleLock(lockPath);
    else if (Date.now() - startedAt >= timeoutMs) return false;
    // Random, so that many waiters do not retry in step.
    if (current.exists) sleepSyncMs(10 + Math.floor(Math.random() * 30));
    if (Date.now() - startedAt >= timeoutMs + LOCK_UNREADABLE_GRACE_MS) return false;
  }
}

export function releaseLibraryLock() {
  if (!heldLock) return;
  heldLock.depth -= 1;
  if (heldLock.depth > 0) return;
  const { path: lockPath, token } = heldLock;
  heldLock = null;
  if (lockPath === null) return; // the parent's lock
  // Never delete a lock that was taken over because this process was suspended for too long.
  if (readLock(lockPath).owner?.token !== token) return;
  try {
    unlinkSyncSafe(lockPath);
  } catch {
    try {
      // A virus scanner may keep the file open on Windows; mark it free instead.
      fs.writeFileSync(lockPath, JSON.stringify({ token, released: true }));
    } catch {
      // expires by owner pid
    }
  }
}

/** Token for child CLI processes started while this process holds the lock (LOCK_TOKEN_ENV). */
export function heldLockToken() {
  return heldLock ? heldLock.token : null;
}

function lockTimeoutResult(base) {
  return {
    exitCode: EXIT_CODES.FAILURE,
    payload: {
      ok: false,
      ...base,
      errors: [
        makeError(
          'LOCK_TIMEOUT',
          `Another orca-skill process is changing this library; nothing was changed. Try again in a moment. If none is running, delete ${path.join(base.library, LOCK_FILENAME)}`,
          { path: path.join(base.library, LOCK_FILENAME) }
        ),
      ],
    },
  };
}

// ---------------------------------------------------------------------------
// SKILL.md YAML frontmatter parser (tolerant, zero dependencies)
// ---------------------------------------------------------------------------

const DOUBLE_QUOTE_ESCAPES = { n: '\n', r: '\r', t: '\t', 0: '\0' };

/** A plain (unquoted) scalar: drop an inline comment, which needs whitespace before the `#`. */
function plainYamlScalar(raw) {
  const s = raw.trim();
  const commentIdx = s.search(/\s+#/);
  return (commentIdx >= 0 ? s.slice(0, commentIdx) : s).trim();
}

/**
 * Read a quoted scalar that starts in `first` and may go on in the indented lines from `next`.
 * Returns { value, next } (the line after the closing quote), or null when it is not a well-formed
 * quoted value; the caller then shows the text as it is rather than hiding it.
 *
 * Line breaks fold as in YAML: one becomes a space, each further blank line a newline, and in double
 * quotes a backslash at the end of a line joins without a space.
 */
function readQuotedScalar(first, lines, next) {
  const quote = first[0];
  let text = first.slice(1);
  let out = '';
  for (;;) {
    let joined = false;
    let pendingSpace = ''; // whitespace before a line break is not part of the value
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") {
          out += pendingSpace + "'";
          pendingSpace = '';
          i++;
          continue;
        }
        // Only a comment may follow the closing quote.
        if (!/^(\s+#.*|\s*)$/.test(text.slice(i + 1))) return null;
        return { value: out + pendingSpace, next };
      }
      if (ch === ' ' || ch === '\t') {
        pendingSpace += ch;
        continue;
      }
      out += pendingSpace;
      pendingSpace = '';
      if (quote === '"' && ch === '\\') {
        const esc = text[i + 1];
        if (esc === undefined) {
          joined = true;
          break;
        }
        const code = /^(?:x([0-9a-f]{2})|u([0-9a-f]{4}))/i.exec(text.slice(i + 1));
        if (code) {
          out += String.fromCharCode(Number.parseInt(code[1] || code[2], 16));
          i += code[0].length;
        } else {
          out += DOUBLE_QUOTE_ESCAPES[esc] ?? esc;
          i++;
        }
        continue;
      }
      out += ch;
    }

    let blanks = 0;
    while (next < lines.length && lines[next].trim() === '') {
      blanks++;
      next++;
    }
    // A line without indentation is the next key: the quote was never closed.
    if (next >= lines.length || !/^\s/.test(lines[next])) return null;
    if (blanks > 0) out += '\n'.repeat(blanks);
    else if (!joined) out += ' ';
    text = lines[next].trimStart();
    next++;
  }
}

export function parseSkillFrontmatter(content) {
  const result = { name: null, description: '' };
  if (typeof content !== 'string' || content.length === 0) {
    return result;
  }
  // Strip UTF-8 BOM if present
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const lines = text.split(/\r?\n/);
  if (lines.length < 2 || lines[0].trim() !== '---') {
    return result;
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '---' || trimmed === '...') {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    return result;
  }

  const fmLines = lines.slice(1, endIdx);
  let i = 0;
  while (i < fmLines.length) {
    const line = fmLines[i];
    // Skip blank lines and comments
    if (/^\s*(#.*)?$/.test(line)) {
      i++;
      continue;
    }
    // Only consider top-level key: value lines (no leading indentation)
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:(.*)$/);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1];
    const rest = m[2].trim();
    i++;

    if (key !== 'name' && key !== 'description') {
      continue;
    }

    // Block scalar: |, >, |-, >-, |+, >+
    if (/^[|>][+-]?\d*(\s+#.*)?$/.test(rest)) {
      const style = rest[0]; // '|' literal, '>' folded
      const chomp = rest[1] === '-' ? 'strip' : rest[1] === '+' ? 'keep' : 'clip';
      const blockLines = [];
      let baseIndent = null;

      while (i < fmLines.length) {
        const bl = fmLines[i];
        if (bl.trim() === '') {
          blockLines.push('');
          i++;
          continue;
        }
        const indentMatch = bl.match(/^(\s+)/);
        if (!indentMatch) {
          break;
        }
        const indentLen = indentMatch[1].length;
        if (baseIndent === null) {
          baseIndent = indentLen;
        }
        if (indentLen < baseIndent) {
          break;
        }
        blockLines.push(bl.slice(baseIndent));
        i++;
      }

      // Trim trailing blank lines unless keep
      if (chomp !== 'keep') {
        while (blockLines.length > 0 && blockLines[blockLines.length - 1] === '') {
          blockLines.pop();
        }
      }

      let value;
      if (style === '>') {
        // Fold single newlines into spaces, keep blank lines as paragraph breaks
        const parts = [];
        let para = [];
        for (const bl of blockLines) {
          if (bl === '') {
            if (para.length > 0) {
              parts.push(para.join(' '));
              para = [];
            }
            parts.push('');
          } else {
            para.push(bl);
          }
        }
        if (para.length > 0) {
          parts.push(para.join(' '));
        }
        value = parts.join('\n').trim();
      } else {
        value = blockLines.join('\n').trim();
      }

      if (key === 'name' && value) result.name = value;
      if (key === 'description') result.description = value;
      continue;
    }

    // Quoted value, on the key's own line or starting on the next one
    let quotedStart = rest;
    let quotedNext = i;
    if (rest === '' && i < fmLines.length && /^\s+['"]/.test(fmLines[i])) {
      quotedStart = fmLines[i].trimStart();
      quotedNext = i + 1;
    }
    if (quotedStart.startsWith('"') || quotedStart.startsWith("'")) {
      const quoted = readQuotedScalar(quotedStart, fmLines, quotedNext);
      if (quoted) {
        i = quoted.next;
        const value = quoted.value.trim();
        if (key === 'name' && value) result.name = value;
        if (key === 'description') result.description = value;
        continue;
      }
    }

    // Plain value, possibly with indented continuation lines
    if (rest.length > 0) {
      const cont = [plainYamlScalar(rest)];
      while (i < fmLines.length && /^\s+\S/.test(fmLines[i])) {
        cont.push(fmLines[i].trim());
        i++;
      }
      const value = cont.join(' ');
      if (key === 'name' && value) result.name = value;
      if (key === 'description') result.description = value;
    } else {
      // Empty value after colon; collect indented plain lines if any (not list/map)
      const cont = [];
      while (i < fmLines.length && /^\s+\S/.test(fmLines[i])) {
        const trimmed = fmLines[i].trim();
        if (trimmed.startsWith('- ') || /^[A-Za-z_][A-Za-z0-9_-]*\s*:/.test(trimmed)) {
          break;
        }
        cont.push(trimmed);
        i++;
      }
      if (cont.length > 0) {
        const value = cont.join(' ');
        if (key === 'name' && value) result.name = value;
        if (key === 'description') result.description = value;
      }
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Library inspection
// ---------------------------------------------------------------------------

function getLibrarySkillsDir(libraryRoot) {
  return path.join(libraryRoot, 'skills');
}

function getExpectedSkillDir(libraryRoot, skillName) {
  return path.join(getLibrarySkillsDir(libraryRoot), skillName);
}

function getTrashRoot(libraryRoot) {
  return path.join(libraryRoot, TRASH_DIRNAME);
}

function getTrashMetaDir(libraryRoot) {
  return path.join(getTrashRoot(libraryRoot), TRASH_META_DIRNAME);
}

function getTrashMetaPath(libraryRoot, id) {
  return path.join(getTrashMetaDir(libraryRoot), `${id}.json`);
}

function isValidTrashId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 255 && !id.includes('..') && SKILL_NAME_RE.test(id);
}

/**
 * Builds a filesystem-safe trash directory id `<prefix>-<ts>[suffix]` whose filename and
 * `<id>.json` sidecar stay within the 255-byte NAME_MAX limit even for very long skill names.
 */
function buildTrashEntryId(skillName, ts, suffix = '') {
  const tail = `-${ts}${suffix}`;
  // Leave headroom for ".<id>.json.tmp.<pid>.<hex>" (~35 chars) so atomic sidecar writes stay <= 255 bytes.
  const maxPrefixLen = Math.max(1, 220 - tail.length);
  const prefix = skillName.length > maxPrefixLen ? skillName.slice(0, maxPrefixLen) : skillName;
  return `${prefix}${tail}`;
}

function allocateTrashPath(libraryRoot, skillName, ts, excludePath = null) {
  const trashRoot = getTrashRoot(libraryRoot);
  fs.mkdirSync(trashRoot, { recursive: true });
  let id = buildTrashEntryId(skillName, ts);
  let candidate = path.join(trashRoot, id);
  if (fs.existsSync(candidate) || (excludePath && pathsEqual(candidate, excludePath))) {
    id = buildTrashEntryId(skillName, ts, `-${crypto.randomBytes(3).toString('hex')}`);
    candidate = path.join(trashRoot, id);
  }
  return { id, path: candidate };
}

function parseTrashIdFallback(id) {
  const m = /^(.+)-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?(?:-[a-f0-9]+)?$/.exec(id);
  if (m && isValidSkillName(m[1])) {
    return {
      name: m[1],
      trashedAt: `${m[2]}-${m[3]}-${m[4]}T${m[5]}:${m[6]}:${m[7]}.000Z`,
    };
  }
  return { name: id, trashedAt: null };
}

function writeTrashMetaBestEffort(libraryRoot, id, info) {
  try {
    const metaDir = getTrashMetaDir(libraryRoot);
    fs.mkdirSync(metaDir, { recursive: true });
    const record = {
      version: TRASH_META_VERSION,
      id,
      name: info.name,
      trashedAt: info.trashedAt || new Date().toISOString(),
      reason: info.reason || 'remove',
      ...(info.from ? { from: info.from } : {}),
      ...(info.meta && typeof info.meta === 'object' && !Array.isArray(info.meta) ? { meta: info.meta } : {}),
    };
    writeFileAtomic(getTrashMetaPath(libraryRoot, id), JSON.stringify(record, null, 2) + '\n');
  } catch {
    // best-effort metadata sidecar; never fail the move itself
  }
}

function readTrashMeta(libraryRoot, id) {
  try {
    const raw = fs.readFileSync(getTrashMetaPath(libraryRoot, id), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // missing or unreadable sidecar
  }
  return null;
}

function removeTrashMetaBestEffort(libraryRoot, id) {
  try {
    fs.rmSync(getTrashMetaPath(libraryRoot, id), { force: true });
  } catch {
    // ignore
  }
}

function isValidTrashSkillDir(libraryRoot, id) {
  const entryDir = path.join(getTrashRoot(libraryRoot), id);
  try {
    const lst = fs.lstatSync(entryDir);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return false;
  } catch {
    return false;
  }
  // An edited copy can lack SKILL.md because that file is what the user deleted. The rest must
  // still be visible in the trash, not silently lost there.
  return hasSkillFile(entryDir) || readTrashMeta(libraryRoot, id)?.reason === MODIFIED_TRASH_REASON;
}

function countTrashEntries(libraryRoot) {
  const trashRoot = getTrashRoot(libraryRoot);
  let entries;
  try {
    entries = fs.readdirSync(trashRoot, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries) {
    // Fast path for `list`: avoids per-entry lstat/stat(SKILL.md); full validation runs in `trash list`.
    if (entry.isDirectory() && isValidTrashId(entry.name)) count++;
  }
  return count;
}

function readTrashEntries(libraryRoot) {
  const trashRoot = getTrashRoot(libraryRoot);
  let entries;
  try {
    entries = fs.readdirSync(trashRoot, { withFileTypes: true });
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return [];
    throw err;
  }

  const items = [];
  for (const entry of entries) {
    const id = entry.name;
    if (!isValidTrashId(id)) continue;
    const entryDir = path.join(trashRoot, id);
    if (!isValidTrashSkillDir(libraryRoot, id)) continue;

    const sidecar = readTrashMeta(libraryRoot, id);
    const fallback = parseTrashIdFallback(id);
    const name = sidecar && isValidSkillName(sidecar.name) ? sidecar.name : fallback.name;

    let fm = { name: null, description: '' };
    try {
      fm = parseSkillFrontmatter(fs.readFileSync(path.join(entryDir, SKILL_FILENAME), 'utf8'));
    } catch {
      // tolerate unreadable SKILL.md
    }

    let trashedAt = typeof sidecar?.trashedAt === 'string' && sidecar.trashedAt ? sidecar.trashedAt : fallback.trashedAt;
    if (!trashedAt) {
      try {
        trashedAt = fs.statSync(entryDir).mtime.toISOString();
      } catch {
        trashedAt = new Date(0).toISOString();
      }
    }

    const rawTags = Array.isArray(sidecar?.meta?.tags) ? sidecar.meta.tags : [];
    const tags = rawTags.filter((t) => typeof t === 'string' && t.trim().length > 0);
    const reason = typeof sidecar?.reason === 'string' && sidecar.reason ? sidecar.reason : 'remove';

    items.push({
      id,
      name,
      displayName: fm.name || name,
      description: fm.description || '',
      trashedAt,
      reason,
      // Where an edited copy came from, and whether it can become a library skill again.
      ...(typeof sidecar?.from?.path === 'string' ? { from: sidecar.from.path } : {}),
      ...(hasSkillFile(entryDir) ? {} : { restorable: false }),
      tags,
      fileCount: countRegularFiles(entryDir),
      existsInLibrary: isValidSkillName(name) ? hasValidSkillInLibrary(libraryRoot, name) : false,
    });
  }

  items.sort((a, b) => {
    if (a.trashedAt !== b.trashedAt) return a.trashedAt > b.trashedAt ? -1 : 1;
    return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
  });
  return items;
}

function hasValidSkillInLibrary(libraryRoot, skillName) {
  const skillDir = getExpectedSkillDir(libraryRoot, skillName);
  const skillMd = path.join(skillDir, SKILL_FILENAME);
  try {
    const dirStat = fs.statSync(skillDir);
    if (!dirStat.isDirectory()) return false;
    const mdStat = fs.statSync(skillMd);
    return mdStat.isFile();
  } catch {
    return false;
  }
}

function readLibrarySkills(libraryRoot) {
  const skillsDir = getLibrarySkillsDir(libraryRoot);
  const skills = new Map();
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return skills;
    }
    throw err;
  }

  for (const entry of entries) {
    const name = entry.name;
    if (!isValidSkillName(name)) continue;
    if (!hasValidSkillInLibrary(libraryRoot, name)) continue;
    const skillDir = getExpectedSkillDir(libraryRoot, name);
    const skillMdPath = path.join(skillDir, SKILL_FILENAME);
    let fm = { name: null, description: '' };
    try {
      const content = fs.readFileSync(skillMdPath, 'utf8');
      fm = parseSkillFrontmatter(content);
    } catch {
      // Tolerate unreadable/corrupt frontmatter
    }
    skills.set(name, {
      name,
      displayName: fm.name || name,
      description: fm.description || '',
      path: skillDir,
    });
  }

  return skills;
}

// ---------------------------------------------------------------------------
// Library metadata (<lib>/meta.json) & Tag validation
// ---------------------------------------------------------------------------

function getMetaPath(libraryRoot) {
  return path.join(libraryRoot, META_FILENAME);
}

export function validateAndNormalizeTags(rawTags) {
  const seen = new Set();
  const normalized = [];

  for (const raw of rawTags) {
    if (typeof raw !== 'string') {
      return { ok: false, error: makeError('INVALID_TAG', 'Tag must be a string') };
    }
    if (TAG_CONTROL_CHAR_RE.test(raw)) {
      return {
        ok: false,
        error: makeError('INVALID_TAG', `Invalid tag ${JSON.stringify(raw)}: control characters and newlines are not allowed`),
      };
    }
    if (raw.includes(',')) {
      return {
        ok: false,
        error: makeError('INVALID_TAG', `Invalid tag "${raw}": commas are not allowed`),
      };
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const codePointLen = Array.from(trimmed).length;
    if (codePointLen > MAX_TAG_LENGTH) {
      return {
        ok: false,
        error: makeError(
          'INVALID_TAG',
          `Invalid tag "${trimmed}": exceeds maximum length of ${MAX_TAG_LENGTH} characters (got ${codePointLen})`
        ),
      };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
      if (normalized.length > MAX_TAGS_PER_SKILL) {
        return {
          ok: false,
          error: makeError('INVALID_TAG', `Too many tags: maximum is ${MAX_TAGS_PER_SKILL} per skill`),
        };
      }
    }
  }

  return { ok: true, tags: normalized };
}

function validateSingleTag(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: makeError('INVALID_TAG', 'Tag must be a string') };
  }
  if (TAG_CONTROL_CHAR_RE.test(raw)) {
    return {
      ok: false,
      error: makeError('INVALID_TAG', `Invalid tag ${JSON.stringify(raw)}: control characters and newlines are not allowed`),
    };
  }
  if (raw.includes(',')) {
    return {
      ok: false,
      error: makeError('INVALID_TAG', `Invalid tag "${raw}": commas are not allowed`),
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: makeError('INVALID_TAG', 'Tag/category must not be empty'),
    };
  }
  const codePointLen = Array.from(trimmed).length;
  if (codePointLen > MAX_TAG_LENGTH) {
    return {
      ok: false,
      error: makeError(
        'INVALID_TAG',
        `Invalid tag "${trimmed}": exceeds maximum length of ${MAX_TAG_LENGTH} characters (got ${codePointLen})`
      ),
    };
  }
  return { ok: true, tag: trimmed };
}

function readLibraryMeta(libraryRoot) {
  const metaPath = getMetaPath(libraryRoot);
  let raw;
  try {
    raw = fs.readFileSync(metaPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: true, exists: false, path: metaPath, data: { version: META_VERSION, skills: createNameMap() } };
    }
    return {
      ok: false,
      error: makeError('IO_ERROR', `Failed to read ${metaPath}: ${err.message}`, { path: metaPath }),
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: makeError('INVALID_META', `Malformed JSON in ${metaPath}: ${err.message}`, { path: metaPath }),
    };
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    parsed.version !== META_VERSION ||
    (parsed.skills !== undefined && (typeof parsed.skills !== 'object' || parsed.skills === null || Array.isArray(parsed.skills))) ||
    (parsed.globalCategories !== undefined &&
      (!Array.isArray(parsed.globalCategories) || !parsed.globalCategories.every((x) => typeof x === 'string')))
  ) {
    return {
      ok: false,
      error: makeError(
        'INVALID_META',
        `Invalid schema in ${metaPath}: expected { "version": ${META_VERSION}, "skills": { ... }, "globalCategories"?: string[] }`,
        { path: metaPath }
      ),
    };
  }

  // Copy into a prototype-less map; see createNameMap().
  parsed.skills = Object.assign(createNameMap(), parsed.skills || {});
  return { ok: true, exists: true, path: metaPath, data: parsed };
}

function writeLibraryMeta(libraryRoot, data) {
  const metaPath = getMetaPath(libraryRoot);
  fs.mkdirSync(libraryRoot, { recursive: true });
  writeFileAtomic(metaPath, JSON.stringify(data, null, 2) + '\n');
  return metaPath;
}

function getSkillTagsFromMeta(metaData, skillName) {
  const entry = metaData && metaData.skills && metaData.skills[skillName];
  if (!entry || typeof entry !== 'object' || !Array.isArray(entry.tags)) {
    return [];
  }
  return entry.tags.filter((t) => typeof t === 'string');
}

function getGlobalCategoriesFromMeta(metaData) {
  if (!metaData || !Array.isArray(metaData.globalCategories)) {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const cat of metaData.globalCategories) {
    if (typeof cat === 'string' && cat.length > 0 && !seen.has(cat)) {
      seen.add(cat);
      out.push(cat);
    }
  }
  return out;
}

/** Turned off globally on its own (`global skill <name> off`), whatever its categories say. */
function isSkillGlobalOff(metaData, skillName) {
  return metaData?.skills?.[skillName]?.globalOff === true;
}

/** Whether the skill is global: in a global category and not turned off on its own. */
function isSkillGlobal(metaData, skillName) {
  if (isSkillGlobalOff(metaData, skillName)) return false;
  const globalCats = getGlobalCategoriesFromMeta(metaData);
  if (globalCats.length === 0) return false;
  const gcSet = new Set(globalCats);
  const tags = getSkillTagsFromMeta(metaData, skillName);
  return tags.some((t) => gcSet.has(t));
}

function countRegularFiles(dirPath) {
  let count = 0;
  function walk(curDir) {
    let dirents;
    try {
      dirents = fs.readdirSync(curDir, { withFileTypes: true });
    } catch {
      return;
    }
    // The dirent already knows its type: no stat per file (slow on Windows).
    for (const d of dirents) {
      if (d.isSymbolicLink() || isGitMetadataEntry(d.name)) continue;
      if (d.isDirectory()) {
        walk(path.join(curDir, d.name));
      } else if (d.isFile()) {
        count++;
      }
    }
  }
  walk(dirPath);
  return count;
}

// ---------------------------------------------------------------------------
// Workspace record (.orca-skills.json)
// ---------------------------------------------------------------------------

function getRecordPath(workspace) {
  return path.join(workspace, RECORD_FILENAME);
}

/**
 * Skill-name-keyed maps (record `enabled`, meta `skills`) are built without a prototype, so a
 * lookup such as `enabled[name]` can never hit an inherited Object.prototype member
 * (`toString`, `constructor`, ...) and return a function instead of `undefined`.
 * isValidSkillName() refuses those names too; this is the second line of defence for records or
 * meta files written by older versions or by hand. JSON.stringify/Object.keys work unchanged.
 */
function createNameMap() {
  return Object.create(null);
}

function normalizeEnabledMap(enabledMap) {
  const out = createNameMap();
  const keys = Object.keys(enabledMap).sort(cmpAscii);
  for (const name of keys) {
    const norm = normalizeAgents(enabledMap[name] || []);
    if (norm.length > 0) {
      out[name] = norm;
    }
  }
  return out;
}

function cloneEnabledMap(enabledMap) {
  const out = createNameMap();
  for (const [k, v] of Object.entries(enabledMap || {})) {
    out[k] = [...v];
  }
  return out;
}

function readRecord(workspace) {
  const recordPath = getRecordPath(workspace);
  let raw;
  try {
    raw = fs.readFileSync(recordPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return {
        ok: true,
        exists: false,
        path: recordPath,
        diskVersion: null,
        record: { version: RECORD_VERSION, enabled: {} },
      };
    }
    return {
      ok: false,
      error: makeError('RECORD_READ_ERROR', `Failed to read ${recordPath}: ${err.message}`, { path: recordPath }),
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: makeError('INVALID_RECORD', `Malformed JSON in ${recordPath}: ${err.message}`, { path: recordPath }),
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: makeError(
        'INVALID_RECORD',
        `Invalid schema in ${recordPath}: expected object with version 1 or 2`,
        { path: recordPath }
      ),
    };
  }

  // v1 back-compat: { version: 1, enabled: string[] } -> each listed skill = all four agents
  if (parsed.version === 1) {
    if (!Array.isArray(parsed.enabled) || !parsed.enabled.every((x) => typeof x === 'string')) {
      return {
        ok: false,
        error: makeError(
          'INVALID_RECORD',
          `Invalid schema in ${recordPath}: expected { "version": 1, "enabled": string[] }`,
          { path: recordPath }
        ),
      };
    }
    const enabledObj = createNameMap();
    for (const name of Array.from(new Set(parsed.enabled)).sort(cmpAscii)) {
      enabledObj[name] = [...ALL_AGENT_IDS];
    }
    return {
      ok: true,
      exists: true,
      path: recordPath,
      diskVersion: 1,
      record: { version: RECORD_VERSION, enabled: enabledObj },
    };
  }

  // v2: { version: 2, enabled: { "<skill>": string[] } }
  if (parsed.version === RECORD_VERSION) {
    if (!parsed.enabled || typeof parsed.enabled !== 'object' || Array.isArray(parsed.enabled)) {
      return {
        ok: false,
        error: makeError(
          'INVALID_RECORD',
          `Invalid schema in ${recordPath}: expected { "version": ${RECORD_VERSION}, "enabled": { "<skill>": string[] } }`,
          { path: recordPath }
        ),
      };
    }
    const enabledObj = createNameMap();
    for (const name of Object.keys(parsed.enabled).sort(cmpAscii)) {
      // A key that is not a valid skill name (e.g. "../../etc/passwd" in a hand-edited or
      // untrusted .orca-skills.json) would otherwise be joined into paths by list/doctor and probe
      // files outside the workspace (v1.0.0 review D8). Such keys are ignored.
      if (!isValidSkillName(name)) continue;
      const val = parsed.enabled[name];
      if (!Array.isArray(val) || !val.every((x) => typeof x === 'string' && AGENT_ID_SET.has(x))) {
        return {
          ok: false,
          error: makeError(
            'INVALID_RECORD',
            `Invalid agent list for "${name}" in ${recordPath}: expected array of ${ALL_AGENT_IDS.join(', ')}`,
            { path: recordPath }
          ),
        };
      }
      const norm = normalizeAgents(val);
      if (norm.length > 0) {
        enabledObj[name] = norm;
      }
    }
    return {
      ok: true,
      exists: true,
      path: recordPath,
      diskVersion: 2,
      record: { version: RECORD_VERSION, enabled: enabledObj },
    };
  }

  return {
    ok: false,
    error: makeError(
      'INVALID_RECORD',
      `Invalid schema in ${recordPath}: unsupported record version ${JSON.stringify(parsed.version)}`,
      { path: recordPath }
    ),
  };
}

function writeRecord(workspace, enabledMap) {
  const recordPath = getRecordPath(workspace);
  const normalized = normalizeEnabledMap(enabledMap);
  const record = { version: RECORD_VERSION, enabled: normalized };
  writeFileAtomic(recordPath, JSON.stringify(record, null, 2) + '\n');
  return { path: recordPath, exists: true, ...record };
}

// ---------------------------------------------------------------------------
// Workspace registry (<lib>/workspaces.json)
// ---------------------------------------------------------------------------

function getWorkspacesRegistryPath(libraryRoot) {
  return path.join(libraryRoot, WORKSPACES_FILENAME);
}

/**
 * Read `<lib>/workspaces.json`, skipping (and optionally pruning) paths that no longer exist.
 */
function readWorkspaceRegistry(libraryRoot, { pruneWrite = true } = {}) {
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

function registerWorkspace(libraryRoot, workspace, { checkOnly = false } = {}) {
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

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest('hex');
}

function sha256String(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function getTargetByDir(dir) {
  return TARGETS.find((t) => t.dir === dir) || null;
}

// ---------------------------------------------------------------------------
// Mirror directory helpers (copy, ownership marker, safe swap/remove)
// ---------------------------------------------------------------------------

/**
 * Removing a folder of ours takes two steps:
 *   1. rename it to a hidden name next to it. On Windows that fails as a whole while a file inside
 *      is open, so the folder is either untouched (and still managed) or gone for every reader;
 *   2. delete the hidden folder. If that stops halfway, the removal still counts as done and
 *      `sweepLeftovers` finishes it during a later command.
 * Hidden names are never listed, linked or reported as a skill or conflict. `old` and `tmp` folders
 * lie in agent folders that belong to the user, so there a sweep also wants our marker inside.
 */
const HIDDEN_MIRROR_RE = /^\.(.+)\.orca-skill-(?:old|tmp)-[0-9a-f]{12}$/;
const HIDDEN_TRASH_RE = /^\.orca-skill-deleted-[0-9a-f]{12}$/;
const randomTag = () => crypto.randomBytes(6).toString('hex');

/** Hidden name that a managed entry gets while it is being replaced or removed. */
function retiredMirrorPath(entryPath, kind = 'old') {
  return path.join(path.dirname(entryPath), `.${path.basename(entryPath)}.orca-skill-${kind}-${randomTag()}`);
}

/**
 * Delete a hidden folder without ever following symlinks out of it. Goes on past files that cannot
 * be deleted; the marker goes last, because it is what proves that the rest is ours. Never throws.
 */
function deleteHiddenFolder(dirPath) {
  const attempt = (fn) => {
    try {
      fn();
      return true;
    } catch (err) {
      return Boolean(err && err.code === 'ENOENT');
    }
  };
  const empty = (dir, isRoot) => {
    let dirents;
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    let done = true;
    for (const d of dirents) {
      if (isRoot && d.name === MIRROR_MARKER_FILENAME) continue;
      const child = path.join(dir, d.name);
      // A junction is reported as a symlink, never as a directory.
      const gone = d.isDirectory() ? empty(child, false) && attempt(() => rmdirSyncSafe(child)) : attempt(() => unlinkSyncSafe(child));
      if (!gone) done = false;
    }
    return done;
  };
  let st;
  try {
    st = fs.lstatSync(dirPath);
  } catch {
    return;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    attempt(() => unlinkSyncSafe(dirPath));
    return;
  }
  if (empty(dirPath, true) && attempt(() => unlinkSyncSafe(path.join(dirPath, MIRROR_MARKER_FILENAME)))) {
    attempt(() => rmdirSyncSafe(dirPath));
  }
}

function assertRealDirectory(dirPath) {
  const st = fs.lstatSync(dirPath);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`Refusing to remove a non-directory: ${dirPath}`);
}

/** Remove a managed copy. Throws only if it is still there, complete. */
function removeMirrorDirectory(dirPath) {
  assertRealDirectory(dirPath);
  const hidden = retiredMirrorPath(dirPath);
  renameDirSync(dirPath, hidden);
  deleteHiddenFolder(hidden);
}

/** Delete a trash entry for good. Throws only if it is still there, complete. */
function deleteTrashEntry(entryDir) {
  assertRealDirectory(entryDir);
  const hidden = path.join(path.dirname(entryDir), `.orca-skill-deleted-${randomTag()}`);
  renameDirSync(entryDir, hidden);
  deleteHiddenFolder(hidden);
}

/** Whether `<targetDir>/<name>` is a hidden folder of ours that a removal could not finish. */
function isMirrorLeftover(libraryRoot, targetDir, name) {
  const match = HIDDEN_MIRROR_RE.exec(name);
  if (!match) return false;
  const dir = path.join(targetDir, name);
  try {
    if (!fs.lstatSync(dir).isDirectory()) return false;
    if (fs.readdirSync(dir).length === 0) return true;
  } catch {
    return false;
  }
  const { valid, marker } = readMirrorMarker(dir);
  return valid && marker.skill === match[1] && isPathInside(canonicalPath(getLibrarySkillsDir(libraryRoot)), canonicalPath(marker.library));
}

/** Finish removals that an open file or a crash interrupted. Call it under the library lock. */
function sweepLeftovers({ library, home, workspace }) {
  const names = (dir) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  };
  const reg = readWorkspaceRegistry(library, { pruneWrite: false });
  const targetDirs = new Set(ALL_GLOBAL_TARGETS.map((t) => path.join(home, t.relDir)));
  for (const ws of [workspace, ...(reg.ok ? reg.workspaces : [])]) {
    for (const t of TARGETS) targetDirs.add(path.join(ws, t.dir));
  }
  for (const dir of targetDirs) {
    for (const name of names(dir)) {
      if (isMirrorLeftover(library, dir, name)) deleteHiddenFolder(path.join(dir, name));
    }
  }
  const trashRoot = getTrashRoot(library);
  for (const name of names(trashRoot)) {
    if (HIDDEN_TRASH_RE.test(name)) deleteHiddenFolder(path.join(trashRoot, name));
  }
}

/**
 * Copy one library file into a mirror and return the marker fields describing the copy.
 *
 * Mirrors used to be hard links to the library. A hard link is the same file, so any program that
 * writes in place (`>>`, many editors, an agent's edit tool) changed the library and every other
 * workspace at once, without a trace. A mirror is therefore always an independent copy now.
 * COPYFILE_FICLONE still shares disk blocks copy-on-write where the file system supports it.
 *
 * Size and hash are taken from the copy, not the source: if the library file changes while it is
 * being copied, the marker must describe what is really in the mirror.
 */
function copyMirrorFile(srcFile, dstFile, mode) {
  fs.copyFileSync(srcFile, dstFile, fs.constants.COPYFILE_FICLONE);
  try {
    fs.chmodSync(dstFile, mode);
  } catch {
    // ignore chmod failures
  }
  const st = fs.lstatSync(dstFile);
  return { size: st.size, mtimeMs: st.mtimeMs, sha256: sha256File(dstFile) };
}

/**
 * Files and folders that tools create by themselves inside a skill when they *run* it, never as
 * part of what the skill ships: Python byte-code caches and OS folder metadata.
 *
 * Why this matters: in mirror mode (.agents/skills everywhere, and every target on Windows) a
 * mirror holds real files, so running `python3 .agents/skills/foo/run.py` once drops a
 * `__pycache__/` there. Without this list that folder counted as "mirror modified by user" and the
 * skill could then never be disabled, resynced or removed. These entries are neither mirrored from
 * the library nor counted when a mirror is checked; removing a mirror still deletes them because
 * removeMirrorDirectory() removes the whole folder. scripts/sync-*.mjs skip the same names.
 */
function isToolGeneratedEntry(name, isDirectory) {
  if (isDirectory) return name === '__pycache__';
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.pyc') ||
    lower.endsWith('.pyo') ||
    lower === '.ds_store' ||
    lower === 'thumbs.db' ||
    lower === 'desktop.ini'
  );
}

/**
 * Scan a library skill directory for mirror creation or verification.
 * Returns { libReal, dirs: Map<relPosix, mode>, files: Map<relPosix, { absPath, size, mtimeMs, mode }>, symlinks: Map<relPosix, linkTarget> }.
 */
function scanLibrarySkillTree(libSkillDir) {
  const libReal = fs.realpathSync(libSkillDir);
  // Reuse the scanned library tree across workspaces/targets during read-only commands (list).
  const cache = getLibTreeCache();
  if (cache && cache.has(libReal)) {
    return cache.get(libReal);
  }
  const dirs = new Map();
  const files = new Map();
  const symlinks = new Map();

  function walk(curDir, relPrefix) {
    const dirents = fs.readdirSync(curDir, { withFileTypes: true });
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      if (!relPrefix && d.name === MIRROR_MARKER_FILENAME) {
        continue;
      }
      // A repository's history is not part of the skill (libraries filled by older versions have it).
      if (isGitMetadataEntry(d.name)) {
        continue;
      }
      // Caches created by running the skill are never copied into mirrors (see isToolGeneratedEntry).
      if (isToolGeneratedEntry(d.name, d.isDirectory())) {
        continue;
      }
      const absPath = path.join(curDir, d.name);
      const relPosix = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      const lst = fs.lstatSync(absPath);

      if (lst.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(absPath);
        const lexicalTarget = canonicalPath(path.resolve(path.dirname(absPath), rawTarget));
        if (!isPathInside(libReal, lexicalTarget)) {
          throw new Error(`Library skill symlink "${relPosix}" escapes skill directory (${rawTarget})`);
        }
        let linkTarget = rawTarget;
        try {
          const realTarget = fs.realpathSync(absPath);
          if (!isPathInside(libReal, realTarget)) {
            throw new Error(`Library skill symlink "${relPosix}" resolves outside skill directory (${rawTarget})`);
          }
          if (path.isAbsolute(rawTarget)) {
            linkTarget = toPosixPath(path.relative(path.dirname(absPath), realTarget));
          }
        } catch (err) {
          if (err && err.message && err.message.includes('resolves outside')) {
            throw err;
          }
          if (path.isAbsolute(rawTarget)) {
            linkTarget = toPosixPath(path.relative(path.dirname(absPath), lexicalTarget));
          }
        }
        symlinks.set(relPosix, linkTarget);
        continue;
      }

      if (lst.isDirectory()) {
        dirs.set(relPosix, lst.mode & 0o777);
        walk(absPath, relPosix);
        continue;
      }

      if (lst.isFile()) {
        files.set(relPosix, {
          absPath,
          size: lst.size,
          mtimeMs: lst.mtimeMs,
          mode: lst.mode & 0o777,
        });
      }
    }
  }

  walk(libReal, '');
  const tree = { libReal, dirs, files, symlinks };
  if (cache) cache.set(libReal, tree);
  return tree;
}

function readMirrorMarker(mirrorDir) {
  const markerPath = path.join(mirrorDir, MIRROR_MARKER_FILENAME);
  let lst;
  try {
    lst = fs.lstatSync(markerPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, valid: false };
    }
    return { exists: true, valid: false };
  }
  if (!lst.isFile() || lst.isSymbolicLink()) {
    return { exists: true, valid: false };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch {
    return { exists: true, valid: false };
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    parsed.managedBy !== 'orca-skill' ||
    parsed.version !== MIRROR_MARKER_VERSION ||
    typeof parsed.skill !== 'string' ||
    typeof parsed.library !== 'string' ||
    !parsed.files ||
    typeof parsed.files !== 'object' ||
    Array.isArray(parsed.files)
  ) {
    return { exists: true, valid: false };
  }
  return { exists: true, valid: true, marker: parsed };
}

/**
 * Build a fresh mirror in a hidden temp sibling dir inside targetDirAbs, then
 * atomically swap it into `<targetDirAbs>/<skillName>` and safely remove any old entry.
 */
function buildAndInstallMirror(targetDirAbs, skillName, libSkillDir, { beforeSwap } = {}) {
  fs.mkdirSync(targetDirAbs, { recursive: true });
  const destPath = path.join(targetDirAbs, skillName);
  const tmpNew = retiredMirrorPath(destPath, 'tmp');
  const tmpOld = retiredMirrorPath(destPath);

  const tree = scanLibrarySkillTree(libSkillDir);
  const markerFiles = {};

  try {
    fs.mkdirSync(tmpNew, { recursive: true });

    // Create subdirectories first (sorted ensures parents before children)
    for (const [relPosix, mode] of tree.dirs.entries()) {
      const dstDir = path.join(tmpNew, ...relPosix.split('/'));
      fs.mkdirSync(dstDir, { recursive: true, mode });
    }

    // Copy regular files
    const sortedFileKeys = Array.from(tree.files.keys()).sort(cmpAscii);
    for (const relPosix of sortedFileKeys) {
      const meta = tree.files.get(relPosix);
      const dstFile = path.join(tmpNew, ...relPosix.split('/'));
      fs.mkdirSync(path.dirname(dstFile), { recursive: true });
      const copied = copyMirrorFile(meta.absPath, dstFile, meta.mode);
      // mtimeMs lets read-only checks (list) skip hashing unchanged copies; libMtimeMs does the
      // same for the library file it came from. `hardlink: false` keeps the marker readable by
      // older versions, which treat it as their copy fallback.
      markerFiles[relPosix] = {
        size: copied.size,
        mtimeMs: copied.mtimeMs,
        libMtimeMs: meta.mtimeMs,
        sha256: copied.sha256,
        hardlink: false,
      };
    }

    // Reproduce internal relative symlinks (on Windows without symlink privilege, fall back cleanly)
    const sortedSymlinkKeys = Array.from(tree.symlinks.keys()).sort(cmpAscii);
    for (const relPosix of sortedSymlinkKeys) {
      const linkTarget = tree.symlinks.get(relPosix);
      const dstLink = path.join(tmpNew, ...relPosix.split('/'));
      fs.mkdirSync(path.dirname(dstLink), { recursive: true });
      try {
        fs.symlinkSync(linkTarget, dstLink);
        markerFiles[relPosix] = {
          size: Buffer.byteLength(linkTarget, 'utf8'),
          sha256: sha256String(linkTarget),
          hardlink: false,
          symlink: linkTarget,
        };
      } catch (symErr) {
        if (!IS_WINDOWS || !symErr || (symErr.code !== 'EPERM' && symErr.code !== 'EACCES')) {
          throw symErr;
        }
        const srcLinkPath = path.join(tree.libReal, ...relPosix.split('/'));
        const resolvedTarget = path.resolve(path.dirname(srcLinkPath), linkTarget);
        const targetStat = fs.statSync(resolvedTarget);
        if (targetStat.isDirectory()) {
          fs.symlinkSync(resolvedTarget, dstLink, 'junction');
          markerFiles[relPosix] = {
            size: Buffer.byteLength(linkTarget, 'utf8'),
            sha256: sha256String(linkTarget),
            hardlink: false,
            symlink: linkTarget,
          };
        } else {
          const copied = copyMirrorFile(resolvedTarget, dstLink, targetStat.mode & 0o777);
          markerFiles[relPosix] = {
            size: copied.size,
            mtimeMs: copied.mtimeMs,
            libMtimeMs: targetStat.mtimeMs,
            sha256: copied.sha256,
            hardlink: false,
          };
        }
      }
    }

    // Sort keys deterministically in marker
    const sortedMarkerFiles = {};
    for (const k of Object.keys(markerFiles).sort(cmpAscii)) {
      sortedMarkerFiles[k] = markerFiles[k];
    }

    const marker = {
      managedBy: 'orca-skill',
      version: MIRROR_MARKER_VERSION,
      skill: skillName,
      library: tree.libReal,
      files: sortedMarkerFiles,
    };
    writeFileAtomic(
      path.join(tmpNew, MIRROR_MARKER_FILENAME),
      JSON.stringify(marker, null, 2) + '\n'
    );

    // The new copy is complete: only now may the caller move the old one out of the way.
    beforeSwap?.();

    // Swap into place
    let hadExisting = false;
    try {
      fs.lstatSync(destPath);
      hadExisting = true;
    } catch {
      hadExisting = false;
    }

    if (!hadExisting) {
      renameSyncSafe(tmpNew, destPath);
    } else {
      renameDirSync(destPath, tmpOld);
      try {
        renameSyncSafe(tmpNew, destPath);
      } catch (swapErr) {
        try {
          if (!fs.existsSync(destPath)) {
            renameSyncSafe(tmpOld, destPath);
          }
        } catch {
          // ignore rollback error
        }
        throw swapErr;
      }

      // Old entry: a legacy symlink or the previous mirror.
      deleteHiddenFolder(tmpOld);
    }
  } catch (err) {
    deleteHiddenFolder(tmpNew);
    throw err;
  }

  return {
    status: 'linked',
    owned: true,
    mode: 'mirror',
    hardlinked: false,
    path: destPath,
    target: tree.libReal,
  };
}

// ---------------------------------------------------------------------------
// Mirrors the user has edited
//
// Nothing ever discards such a mirror on its own. Commands that would have to delete it stop with
// MIRROR_MODIFIED (or REMOVE_BLOCKED) until the user picks one of two outcomes (a third, `restore`,
// is `trash` with the library version put back in the same place; see restoreModifiedMirror):
//   trash: the edited folder moves to <lib>/.trash/ and can be restored from there;
//   keep:  the folder stays where it is and becomes the project's own (only our marker is
//          removed), so it is never managed, resynced or in the way of `remove` again.
// ---------------------------------------------------------------------------

const MODIFIED_CHOICES = Object.freeze(['trash', 'keep', 'restore']);
const MODIFIED_TRASH_REASON = 'modified-mirror';

function mirrorModifiedError(name, mirrorPath) {
  return makeError(
    'MIRROR_MODIFIED',
    `The copy of "${name}" at ${mirrorPath} was edited, so nothing was changed. Run again with --modified trash (move it to the trash) or --modified keep (leave it to the project)`,
    { name, path: mirrorPath }
  );
}

/**
 * Move a folder, falling back to copy + delete when the trash is on another file system. If it
 * fails, the original is complete and there is no copy in the trash.
 */
function moveDirectory(src, dst) {
  try {
    renameDirSync(src, dst);
  } catch (err) {
    if (!err || err.code !== 'EXDEV') throw err;
    try {
      fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
      // Fails before it deletes anything when a file is open.
      removeMirrorDirectory(src);
    } catch (moveErr) {
      rmDirBestEffort(dst);
      throw moveErr;
    }
  }
}

/**
 * Apply the user's choice to one edited mirror (already identified by an inspection with
 * `userModified`). Returns { action: 'trashed' | 'kept', path, trashId? }; throws on I/O errors.
 */
function settleModifiedMirror(library, name, mirrorPath, choice, { workspace = null, target = null } = {}) {
  // Look again right before acting: the inspection may be older than another program's change.
  const st = fs.lstatSync(mirrorPath);
  if (st.isSymbolicLink() || !st.isDirectory() || !readMirrorMarker(mirrorPath).valid) {
    throw new Error('it is no longer a managed copy');
  }
  if (choice === 'keep') {
    unlinkSyncSafe(path.join(mirrorPath, MIRROR_MARKER_FILENAME));
    return { action: 'kept', path: mirrorPath };
  }
  const alloc = allocateTrashPath(library, name, formatTimestamp());
  const metaRes = readLibraryMeta(library);
  // Written first: an entry without SKILL.md is only recognised in the trash by its sidecar.
  writeTrashMetaBestEffort(library, alloc.id, {
    name,
    reason: MODIFIED_TRASH_REASON,
    meta: metaRes.ok ? metaRes.data.skills[name] : null,
    from: { workspace, target, path: mirrorPath },
  });
  try {
    moveDirectory(mirrorPath, alloc.path);
  } catch (err) {
    removeTrashMetaBestEffort(library, alloc.id);
    throw err;
  }
  try {
    // The marker describes a mirror; a restored skill must not carry it into the library.
    unlinkSyncSafe(path.join(alloc.path, MIRROR_MARKER_FILENAME));
  } catch {
    // harmless leftover: library scans skip a marker at the top level
  }
  return { action: 'trashed', path: mirrorPath, trashId: alloc.id };
}

/**
 * Put the library version back where an edited copy is; the edited copy goes to the recycle bin. The
 * new copy is built first, so a failure leaves the edited one in place. Should the very last rename
 * fail, `err.settled` says that the edited copy is in the recycle bin already.
 */
function restoreModifiedMirror(library, name, mirrorPath, from) {
  let settled = null;
  try {
    buildAndInstallMirror(path.dirname(mirrorPath), name, canonicalPath(getExpectedSkillDir(library, name)), {
      beforeSwap: () => {
        settled = settleModifiedMirror(library, name, mirrorPath, 'trash', from);
      },
    });
  } catch (err) {
    if (settled) err.settled = settled;
    throw err;
  }
  return settled;
}

/** Trash entries normally need a SKILL.md; an edited copy is kept even when the user deleted it. */
function hasSkillFile(entryDir) {
  try {
    return fs.statSync(path.join(entryDir, SKILL_FILENAME)).isFile();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Symlink & Mirror inspection / ownership checks
// ---------------------------------------------------------------------------

/** Detail of a mirror made by an older version whose files are still the library's own files. */
const MIRROR_SHARED_DETAIL = 'mirror shares files with the library';

function inspectSymlinkLink(workspace, libraryRoot, targetDir, skillName) {
  const linkPath = path.join(workspace, targetDir, skillName);
  if (knownMissing(linkPath)) {
    return { status: 'missing', owned: false, mode: 'symlink', path: linkPath };
  }
  const expectedTarget = canonicalPath(getExpectedSkillDir(libraryRoot, skillName));
  let lstat;
  try {
    lstat = fs.lstatSync(linkPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: 'missing', owned: false, mode: 'symlink', path: linkPath };
    }
    if (err && err.code === 'ENOTDIR') {
      return {
        status: 'conflict',
        owned: false,
        mode: 'symlink',
        path: linkPath,
        detail: 'parent path component is not a directory',
      };
    }
    throw err;
  }

  if (!lstat.isSymbolicLink()) {
    const kind = lstat.isDirectory() ? 'existing directory' : lstat.isFile() ? 'existing file' : 'existing non-symlink entry';
    return { status: 'conflict', owned: false, mode: 'symlink', path: linkPath, detail: kind };
  }

  const rawTarget = fs.readlinkSync(linkPath);
  const resolvedLexical = canonicalPath(path.resolve(path.dirname(linkPath), rawTarget));

  // Try resolving the symlink target on disk
  let targetStat;
  try {
    targetStat = fs.statSync(linkPath);
  } catch {
    // Dangling / broken symlink (ENOENT or ELOOP)
    if (pathsEqual(resolvedLexical, expectedTarget)) {
      return {
        status: 'broken',
        owned: true,
        mode: 'symlink',
        path: linkPath,
        target: rawTarget,
        detail: 'dangling symlink to library skill',
      };
    }
    return {
      status: 'conflict',
      owned: false,
      mode: 'symlink',
      path: linkPath,
      target: rawTarget,
      detail: 'foreign broken symlink',
    };
  }

  let realTarget;
  try {
    realTarget = realpathSyncNative(linkPath);
  } catch {
    realTarget = resolvedLexical;
  }

  if (pathsEqual(realTarget, expectedTarget)) {
    if (!targetStat.isDirectory()) {
      return {
        status: 'broken',
        owned: true,
        mode: 'symlink',
        path: linkPath,
        target: rawTarget,
        detail: 'library skill target is not a directory',
      };
    }
    // Check SKILL.md exists inside target
    const mdPath = path.join(realTarget, SKILL_FILENAME);
    try {
      if (!fs.statSync(mdPath).isFile()) {
        return {
          status: 'broken',
          owned: true,
          mode: 'symlink',
          path: linkPath,
          target: rawTarget,
          detail: 'library skill missing SKILL.md',
        };
      }
    } catch {
      return {
        status: 'broken',
        owned: true,
        mode: 'symlink',
        path: linkPath,
        target: rawTarget,
        detail: 'library skill missing SKILL.md',
      };
    }
    return { status: 'linked', owned: true, mode: 'symlink', path: linkPath, target: rawTarget };
  }

  return {
    status: 'conflict',
    owned: false,
    mode: 'symlink',
    path: linkPath,
    target: rawTarget,
    detail: 'foreign symlink',
  };
}

/**
 * Whether two paths are hard links to one file.
 *
 * Needs BigInt stats: NTFS file ids use all 64 bits (the high 16 are a reuse counter), and the
 * default Number form rounds anything above 2^53, so different files can report the same `ino`.
 * Callers still have to compare the contents before they give up one of the two: some file systems
 * have wider ids than 64 bits or invent them.
 */
function isSameFile(a, b) {
  try {
    const x = fs.lstatSync(a, { bigint: true });
    const y = fs.lstatSync(b, { bigint: true });
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
}

/**
 * Whether this very file, with these very bytes, is also part of a trashed copy of the skill. Only
 * used for hard-linked mirrors made by older versions, see inspectMirrorLink.
 */
function isFileKeptInTrash(libraryRoot, skillName, relPosix, absPath, lst, sha256) {
  if (!(lst.nlink > 1)) return false;
  const trashRoot = getTrashRoot(libraryRoot);
  let ids;
  try {
    ids = fs.readdirSync(trashRoot);
  } catch {
    return false;
  }
  // Trash ids start with the skill name, cut short for very long names (buildTrashEntryId).
  const prefix = skillName.slice(0, 180);
  for (const id of ids) {
    if (!id.startsWith(prefix)) continue;
    try {
      const kept = path.join(trashRoot, id, ...relPosix.split('/'));
      if (isSameFile(kept, absPath) && sha256File(kept) === sha256) return true;
    } catch {
      // not in this trashed copy
    }
  }
  return false;
}

const POSSIBLE_LEFTOVER_DETAIL =
  'existing directory without our marker, but everything in it is identical to the library version: ' +
  'probably left over when an older version could not finish removing it. If you do not need it, delete this folder yourself and try again';

/**
 * Whether an unmarked folder holds nothing but (some of) the library's own files. Versions up to
 * v1.2.1 left such folders behind when a file was open: they deleted the marker first. A copy the
 * user made or kept on purpose can look exactly the same, so this only improves the message; the
 * folder is never removed on this evidence.
 */
function isIdenticalToLibrary(dirPath, libraryRoot, skillName) {
  if (!hasValidSkillInLibrary(libraryRoot, skillName)) return false;
  const same = (dir, prefix, tree) =>
    fs.readdirSync(dir, { withFileTypes: true }).every((d) => {
      if (isToolGeneratedEntry(d.name, d.isDirectory())) return true;
      const abs = path.join(dir, d.name);
      const rel = prefix + d.name;
      if (d.isSymbolicLink()) return tree.symlinks.get(rel) === fs.readlinkSync(abs);
      if (d.isDirectory()) return tree.dirs.has(rel) && same(abs, `${rel}/`, tree);
      const lib = tree.files.get(rel);
      return lib !== undefined && fs.lstatSync(abs).size === lib.size && sha256File(abs) === sha256File(lib.absPath);
    });
  try {
    return same(dirPath, '', scanLibrarySkillTree(getExpectedSkillDir(libraryRoot, skillName)));
  } catch {
    return false;
  }
}

function inspectMirrorLink(workspace, libraryRoot, targetDir, skillName) {
  const linkPath = path.join(workspace, targetDir, skillName);
  if (knownMissing(linkPath)) {
    return { status: 'missing', owned: false, mode: 'mirror', path: linkPath };
  }
  const expectedTarget = canonicalPath(getExpectedSkillDir(libraryRoot, skillName));
  let lstat;
  try {
    lstat = fs.lstatSync(linkPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: 'missing', owned: false, mode: 'mirror', path: linkPath };
    }
    if (err && err.code === 'ENOTDIR') {
      return {
        status: 'conflict',
        owned: false,
        mode: 'mirror',
        path: linkPath,
        detail: 'parent path component is not a directory',
      };
    }
    throw err;
  }

  // Legacy symlink migration or foreign symlink detection
  if (lstat.isSymbolicLink()) {
    const rawTarget = fs.readlinkSync(linkPath);
    const resolvedLexical = canonicalPath(path.resolve(path.dirname(linkPath), rawTarget));
    let isDangling = false;
    let realTarget = resolvedLexical;
    try {
      fs.statSync(linkPath);
      realTarget = realpathSyncNative(linkPath);
    } catch {
      isDangling = true;
    }

    const targetToCheck = isDangling ? resolvedLexical : realTarget;
    if (pathsEqual(targetToCheck, expectedTarget)) {
      return {
        status: 'broken',
        owned: true,
        legacySymlink: true,
        // In a folder shared with another target a symlink into the library is only ours when the
        // record says that folder is in use; callers that clean up unrecorded folders check this.
        sharedFolder: isSharedFolder(workspace, targetDir),
        mode: 'mirror',
        path: linkPath,
        target: rawTarget,
        detail: isDangling ? 'dangling legacy symlink to library skill' : 'legacy symlink, needs mirror',
      };
    }
    return {
      status: 'conflict',
      owned: false,
      mode: 'mirror',
      path: linkPath,
      target: rawTarget,
      detail: isDangling ? 'foreign broken symlink' : 'foreign symlink',
    };
  }

  if (!lstat.isDirectory()) {
    const kind = lstat.isFile() ? 'existing file' : 'existing non-directory entry';
    return { status: 'conflict', owned: false, mode: 'mirror', path: linkPath, detail: kind };
  }

  // Real directory: check ownership marker
  const markerRes = readMirrorMarker(linkPath);
  if (!markerRes.exists && isIdenticalToLibrary(linkPath, libraryRoot, skillName)) {
    return {
      status: 'conflict',
      owned: false,
      possibleLeftover: true,
      mode: 'mirror',
      path: linkPath,
      detail: POSSIBLE_LEFTOVER_DETAIL,
    };
  }
  if (!markerRes.valid) {
    return {
      status: 'conflict',
      owned: false,
      mode: 'mirror',
      path: linkPath,
      detail: markerRes.exists ? 'invalid ownership marker' : 'existing directory',
    };
  }

  const marker = markerRes.marker;
  if (marker.skill !== skillName || !pathsEqual(canonicalPath(marker.library), expectedTarget)) {
    return {
      status: 'conflict',
      owned: false,
      mode: 'mirror',
      path: linkPath,
      detail: 'marker belongs to different skill or library',
    };
  }

  // True while any file is still the library's own file: a mirror made by an older version.
  let hardlinked = false;

  // Inspect library skill tree if present
  const libValid = hasValidSkillInLibrary(libraryRoot, skillName);
  let libTree = null;
  if (libValid) {
    try {
      libTree = scanLibrarySkillTree(expectedTarget);
    } catch {
      libTree = null;
    }
  }

  // Precompute ancestor directories of marker.files keys
  const markerAncestors = new Set();
  for (const rel of Object.keys(marker.files)) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      markerAncestors.add(parts.slice(0, i).join('/'));
    }
  }
  // Older versions also mirrored a repository's `.git`. Its empty folders (refs/tags, ...) are in
  // neither the marker nor the library tree, but they are ours when that `.git` is in the marker.
  const isInsideMirroredGitDir = (rel) => {
    const parts = rel.split('/');
    const i = parts.findIndex((p) => isGitMetadataEntry(p));
    return i >= 0 && markerAncestors.has(parts.slice(0, i + 1).join('/'));
  };

  // Walk mirror directory without following symlinks
  const mirrorDirs = new Set();
  const mirrorFiles = new Map(); // relPosix -> { absPath, size, mtimeMs, sha256, statMatchesMarker }
  const mirrorSymlinks = new Map(); // relPosix -> rawTarget
  let userModified = false;
  // Set when a file is fine to replace but the marker no longer describes it: rebuild the mirror,
  // or the next library update would mistake that file for a user edit.
  let markerOutdated = false;
  const nowMs = Date.now();
  // Avoid trusting mtime equality for files modified within the current clock tick window.
  const RACY_MTIME_WINDOW_MS = 100;

  function getLibSha(relPosix, lFile) {
    if (lFile._sha256 === undefined) {
      lFile._sha256 = sha256File(lFile.absPath);
    }
    return lFile._sha256;
  }

  function walkMirror(curDir, relPrefix) {
    const dirents = fs.readdirSync(curDir, { withFileTypes: true });
    for (const d of dirents) {
      if (!relPrefix && d.name === MIRROR_MARKER_FILENAME) {
        continue;
      }
      // `__pycache__` etc. appear when an agent runs the skill's scripts from the mirror. They are
      // not user edits, so they must not block disable/resync/remove (see isToolGeneratedEntry).
      if (isToolGeneratedEntry(d.name, d.isDirectory())) {
        continue;
      }
      const absPath = path.join(curDir, d.name);
      const relPosix = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      const lst = fs.lstatSync(absPath);

      if (lst.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(absPath);
        mirrorSymlinks.set(relPosix, rawTarget);
        const rec = marker.files[relPosix];
        if (!rec || rec.symlink === undefined || rec.symlink !== rawTarget) {
          userModified = true;
        }
        continue;
      }

      if (lst.isDirectory()) {
        mirrorDirs.add(relPosix);
        walkMirror(absPath, relPosix);
        const inLibDirs = libTree ? libTree.dirs.has(relPosix) : false;
        if (!inLibDirs && !markerAncestors.has(relPosix) && !isInsideMirroredGitDir(relPosix)) {
          userModified = true;
        }
        continue;
      }

      if (lst.isFile()) {
        const rec = marker.files[relPosix];
        const mEntry = {
          absPath,
          size: lst.size,
          mtimeMs: lst.mtimeMs,
          sha256: null,
          statMatchesMarker: false,
        };
        mirrorFiles.set(relPosix, mEntry);
        if (!rec || rec.symlink !== undefined) {
          userModified = true;
          continue;
        }

        const libFile = libTree ? libTree.files.get(relPosix) : null;
        // Mirrors made by older versions are hard links. A file that is still the library's own loses
        // nothing when a copy replaces it. The contents are compared as well, so that a wrong file id
        // can never pass an edit off as the library's file; if they differ, the checks below decide.
        // Copies (`hardlink: false`) skip all of this.
        if (
          rec.hardlink === true &&
          libFile != null &&
          lst.nlink > 1 &&
          lst.size === libFile.size &&
          isSameFile(absPath, libFile.absPath)
        ) {
          mEntry.sha256 = sha256File(absPath);
          if (mEntry.sha256 === getLibSha(relPosix, libFile)) {
            hardlinked = true;
            continue;
          }
        }

        // Cheap fast-path: skip hashing when size and mtime still match the marker and the file
        // is outside the coarse-mtime racy window.
        const statMatchesMarker =
          lst.size === rec.size &&
          typeof rec.mtimeMs === 'number' &&
          lst.mtimeMs === rec.mtimeMs &&
          Math.abs(nowMs - lst.mtimeMs) >= RACY_MTIME_WINDOW_MS;
        mEntry.statMatchesMarker = statMatchesMarker;
        if (statMatchesMarker) {
          // Bytes still match what the marker recorded, so the mirror was not edited by the user.
          continue;
        }

        const mSha = mEntry.sha256 ?? sha256File(absPath);
        mEntry.sha256 = mSha;
        if (lst.size === rec.size && mSha === rec.sha256) continue;

        // The bytes are not the recorded ones. Replacing the file is safe only if they exist
        // elsewhere: in the current library, or (old hard links only) in a trashed copy of this
        // skill, which is where `--replace` moves the previous library version after it had been
        // edited in place. "Has another hard link" alone proves nothing: that other link may be
        // the mirror of another workspace, and migrating both would lose the last copy.
        const matchesCurrentLib =
          libFile != null && lst.size === libFile.size && mSha === getLibSha(relPosix, libFile);
        if (matchesCurrentLib || (rec.hardlink === true && isFileKeptInTrash(libraryRoot, skillName, relPosix, absPath, lst, mSha))) {
          markerOutdated = true;
        } else {
          userModified = true;
        }
        continue;
      }

      // Unexpected special file inside mirror
      userModified = true;
    }
  }

  walkMirror(linkPath, '');

  if (userModified) {
    return {
      status: 'conflict',
      owned: false,
      userModified: true,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: 'mirror modified by user',
    };
  }

  if (!libValid || !libTree) {
    return {
      status: 'broken',
      owned: true,
      userModified: false,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: 'library skill missing',
    };
  }

  // Compare mirror against current library skill tree
  let missingFiles = false;
  let outOfDate = markerOutdated;

  for (const relPosix of libTree.files.keys()) {
    if (!mirrorFiles.has(relPosix)) {
      missingFiles = true;
      break;
    }
  }
  if (!missingFiles) {
    for (const relPosix of libTree.symlinks.keys()) {
      if (!mirrorSymlinks.has(relPosix)) {
        missingFiles = true;
        break;
      }
    }
  }
  if (!missingFiles) {
    for (const relPosix of libTree.dirs.keys()) {
      if (!mirrorDirs.has(relPosix)) {
        missingFiles = true;
        break;
      }
    }
  }

  // Check for stale files removed from library
  for (const relPosix of mirrorFiles.keys()) {
    if (!libTree.files.has(relPosix)) {
      outOfDate = true;
      break;
    }
  }
  if (!outOfDate) {
    for (const relPosix of mirrorSymlinks.keys()) {
      if (!libTree.symlinks.has(relPosix)) {
        outOfDate = true;
        break;
      }
    }
  }
  if (!outOfDate) {
    for (const relPosix of mirrorDirs.keys()) {
      if (!libTree.dirs.has(relPosix)) {
        outOfDate = true;
        break;
      }
    }
  }

  // Check file content (stat fast-path, then sha256)
  if (!missingFiles && !outOfDate) {
    for (const [relPosix, lFile] of libTree.files.entries()) {
      const mFile = mirrorFiles.get(relPosix);
      const rec = marker.files[relPosix];
      if (!mFile || !rec) {
        missingFiles = true;
        break;
      }
      if (mFile.size !== lFile.size) {
        outOfDate = true;
        break;
      }
      const libStatUnchanged =
        mFile.statMatchesMarker &&
        typeof rec.libMtimeMs === 'number' &&
        lFile.mtimeMs === rec.libMtimeMs &&
        Math.abs(nowMs - lFile.mtimeMs) >= RACY_MTIME_WINDOW_MS;
      if (!libStatUnchanged) {
        const mSha = mFile.sha256 !== null ? mFile.sha256 : sha256File(mFile.absPath);
        if (mSha !== getLibSha(relPosix, lFile)) {
          outOfDate = true;
          break;
        }
      }
    }
  }

  if (!missingFiles && !outOfDate) {
    for (const [relPosix, libLinkTarget] of libTree.symlinks.entries()) {
      if (mirrorSymlinks.get(relPosix) !== libLinkTarget) {
        outOfDate = true;
        break;
      }
    }
  }

  if (hardlinked) {
    return {
      status: 'broken',
      owned: true,
      userModified: false,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: MIRROR_SHARED_DETAIL,
    };
  }

  if (missingFiles) {
    return {
      status: 'broken',
      owned: true,
      userModified: false,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: 'mirror missing files',
    };
  }

  if (outOfDate) {
    return {
      status: 'broken',
      owned: true,
      userModified: false,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: 'mirror out of date',
    };
  }

  return {
    status: 'linked',
    owned: true,
    userModified: false,
    mode: 'mirror',
    hardlinked,
    path: linkPath,
    target: expectedTarget,
  };
}

/**
 * True when an inspection result represents an owned, unmodified mirror that is lagging behind
 * the library (out-of-date files or missing newly-added files), or still hard-linked to it by an
 * older version, and can be rebuilt safely. A 1.3.0 symlink in a folder shared with a mirror folder
 * counts as well: it has to become a mirror, and the panel does that on its own.
 */
function isStaleMirrorInfo(info) {
  return Boolean(
    info &&
      info.mode === 'mirror' &&
      info.status === 'broken' &&
      info.owned === true &&
      !info.userModified &&
      (info.legacySymlink
        ? // A recorded 1.3.0 symlink in a shared folder is migrated with the stale mirrors. Callers
          // only ask about recorded entries, so a hand-made link is never migrated by this.
          info.sharedFolder === true && info.detail === 'legacy symlink, needs mirror'
        : info.detail === 'mirror out of date' ||
          info.detail === 'mirror missing files' ||
          info.detail === MIRROR_SHARED_DETAIL)
  );
}

/**
 * Inspect a single target entry for a given skill name.
 * `targetOrDir` may be a TARGETS entry or its `dir` string.
 */
/**
 * When two target folders are the same physical folder (for example `.agents/skills` is a
 * symlink to `.claude/skills`, a common way to share skills between Codex and Claude), only one
 * of them may manage entries. Otherwise enabling for Claude alone created `.claude/skills/<name>`
 * and the next step, "remove it from `.agents/skills` because Codex is not selected", deleted the
 * very same entry while reporting success (v1.0.0 review A#3).
 *
 * Returns the primary target folder that `dir` is an alias of, or null. In a group of folders
 * that resolve to the same real path, the primary is the one that is a real directory (not a
 * symlink); if every member is a symlink, the first one in TARGETS order. `baseDir` is the
 * workspace, or the home folder for the global targets (they use the same relative folders).
 */
function findTargetDirAlias(baseDir, dir) {
  const real = realpathOrNull(path.join(baseDir, dir));
  if (real === null) return null;
  const group = [];
  for (const t of TARGETS) {
    if (group.some((g) => g.dir === t.dir)) continue;
    const otherReal = t.dir === dir ? real : realpathOrNull(path.join(baseDir, t.dir));
    if (otherReal !== null && pathsEqual(otherReal, real)) {
      group.push({ dir: t.dir, isSymlink: isSymlinkPath(path.join(baseDir, t.dir)) });
    }
  }
  if (group.length < 2) return null;
  const primary = group.find((g) => !g.isSymlink) || group[0];
  return primary.dir === dir ? null : primary.dir;
}

/**
 * Identifies the entry `<baseDir>/<dir>/<name>` by the real folder it is in, so that folders which
 * are one physical folder (see effectiveTargetMode) give the same key for the same entry. Commands
 * that visit every target use it to deal with such an entry once.
 */
function entryPhysicalKey(baseDir, dir, name) {
  const real = realpathOrNull(path.join(baseDir, dir)) ?? canonicalPath(path.join(baseDir, dir));
  return path.join(real, name);
}

/**
 * Whether the entry `name` in global folder `gTarget` is one that the global targets `wanted` ask
 * for: either `gTarget` is one of them, or one of them is the same physical folder (see
 * effectiveTargetMode). Without the second half, a skill that is global for `~/.agents/skills` only
 * was removed again through `~/.claude/skills` when that folder is a link to the same folder
 * (the global form of v1.0.0 review A#3).
 */
function isGlobalEntryWanted(homeDir, gTarget, name, wanted) {
  if (wanted.includes(gTarget)) return true;
  const key = entryPhysicalKey(homeDir, gTarget.relDir, name);
  return wanted.some((t) => entryPhysicalKey(homeDir, t.relDir, name) === key);
}

/** The entry `p` by the real folder it is in: two folders that are one folder give the same path. */
function physicalEntryPath(p) {
  const real = realpathOrNull(path.dirname(p)) ?? canonicalPath(path.dirname(p));
  return path.join(real, path.basename(p));
}

function realpathOrNull(p) {
  try {
    return canonicalPath(fs.realpathSync(p));
  } catch {
    return null;
  }
}

function isSymlinkPath(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Relative folders whose entries are mirrors by design (project and user-level tables agree on the
 * mode of a folder). Worked out on first use; the tables are fixed at start-up.
 */
let mirrorDirsCache = null;
function mirrorDirs() {
  if (mirrorDirsCache === null) {
    const dirs = new Set();
    for (const t of TARGETS) if (t.mode === 'mirror') dirs.add(t.dir);
    for (const t of ALL_GLOBAL_TARGETS) if (t.mode === 'mirror') dirs.add(t.relDir);
    mirrorDirsCache = [...dirs];
  }
  return mirrorDirsCache;
}

/**
 * The mode really used for the entries of folder `dir` under `baseDir` (the workspace, or the home
 * folder for the global targets).
 *
 * Normally the target's own `mode`. But when the folder is the same physical folder as a mirror
 * folder (Orca's bot folders: `.claude/skills` and `.agents/skills` are both symlinks to
 * `<bot>/skills`), its entries are mirrors too. Antigravity reads that physical folder through the
 * `.agents/skills` link and does not recognise a skill whose own folder is a symlink to the
 * library, while a real skill folder behind a symlinked parent is fine. Without this the shared
 * folder got symlinks (created for `.claude/skills`, the primary one) and Antigravity saw nothing.
 *
 * An entry that is already a symlink to the library then counts as an old (legacy) symlink that
 * needs a mirror, which is the migration the mirror targets always had.
 */
function effectiveTargetMode(baseDir, dir, ownMode) {
  if (ownMode === 'mirror') return 'mirror';
  const real = realpathOrNull(path.join(baseDir, dir));
  if (real === null) return ownMode;
  for (const other of mirrorDirs()) {
    if (other === dir) continue;
    const otherReal = realpathOrNull(path.join(baseDir, other));
    if (otherReal !== null && pathsEqual(otherReal, real)) return 'mirror';
  }
  return ownMode;
}

/**
 * Whether folder `dir` under `baseDir` is the same physical folder as another folder we manage
 * (project or user-level target). Entries in such a folder are looked at with extra care: a
 * symlink into the library there may have been made by hand (see `sharedFolder` below).
 */
function isSharedFolder(baseDir, dir) {
  const real = realpathOrNull(path.join(baseDir, dir));
  if (real === null) return false;
  const others = new Set([...TARGETS.map((t) => t.dir), ...ALL_GLOBAL_TARGETS.map((t) => t.relDir)]);
  for (const other of others) {
    if (other === dir) continue;
    const otherReal = realpathOrNull(path.join(baseDir, other));
    if (otherReal !== null && pathsEqual(otherReal, real)) return true;
  }
  return false;
}

/**
 * The target folders an agent set uses in `baseDir`: `dirsForAgents`, plus the primary folder of
 * each one that is an alias of another folder (the entry lives there, see findTargetDirAlias).
 */
function dirsForAgentsIn(baseDir, agents) {
  const dirs = new Set(dirsForAgents(agents));
  // Antigravity reads `.agents/skills` as well as `.agent/skills`. When `.agents/skills` is one
  // folder with a folder this set already uses (an Orca Bot), the skill is there already, and a
  // copy in `.agent/skills` would make Antigravity load it twice.
  if (dirs.has('.agent/skills')) {
    const read = realpathOrNull(path.join(baseDir, '.agents/skills'));
    const covered = read !== null && [...dirs].some((dir) => {
      if (dir === '.agent/skills') return false;
      const other = realpathOrNull(path.join(baseDir, dir));
      return other !== null && pathsEqual(other, read);
    });
    if (covered) dirs.delete('.agent/skills');
  }
  for (const dir of [...dirs]) {
    const primaryDir = findTargetDirAlias(baseDir, dir);
    if (primaryDir !== null) dirs.add(primaryDir);
  }
  return dirs;
}

function inspectLink(workspace, libraryRoot, targetOrDir, skillName) {
  const target = typeof targetOrDir === 'string' ? getTargetByDir(targetOrDir) : targetOrDir;
  const dir = target ? target.dir : targetOrDir;
  // A folder shared with a mirror folder holds mirrors (see effectiveTargetMode).
  const mode = target ? effectiveTargetMode(workspace, dir, target.mode) : 'symlink';
  // An aliased folder reports what its primary folder holds, and is never owned, so no command
  // creates, migrates or removes anything through it (see findTargetDirAlias).
  const primaryDir = findTargetDirAlias(workspace, dir);
  if (primaryDir !== null) {
    const primaryInfo = inspectLink(workspace, libraryRoot, primaryDir, skillName);
    // What the folder really holds, as the primary folder reports it: the state, why, and whether
    // the copy was edited. `aliasOf` says which folder it is, so that callers (and the panel) do
    // not count the same entry twice. It is never owned: nothing is changed through it.
    return {
      status: primaryInfo.status,
      owned: false,
      alias: true,
      aliasOf: primaryDir,
      ...(primaryInfo.userModified ? { userModified: true } : {}),
      ...(primaryInfo.possibleLeftover ? { possibleLeftover: true } : {}),
      mode,
      path: path.join(workspace, dir, skillName),
      target: primaryInfo.target,
      detail: primaryInfo.detail ?? `shared folder: ${dir} is the same folder as ${primaryDir}`,
    };
  }
  if (mode === 'mirror') {
    return inspectMirrorLink(workspace, libraryRoot, dir, skillName);
  }
  return inspectSymlinkLink(workspace, libraryRoot, dir, skillName);
}

/**
 * Determine whether an arbitrary symlink at `entryPath` points inside `<lib>/skills/`.
 */
function isSymlinkIntoLibrary(entryPath, libraryRoot) {
  let lstat;
  try {
    lstat = fs.lstatSync(entryPath);
  } catch {
    return { isLibraryLink: false };
  }
  if (!lstat.isSymbolicLink()) {
    return { isLibraryLink: false };
  }
  const rawTarget = fs.readlinkSync(entryPath);
  const libSkillsDir = canonicalPath(getLibrarySkillsDir(libraryRoot));
  const resolvedLexical = canonicalPath(path.resolve(path.dirname(entryPath), rawTarget));

  let broken = false;
  let realTarget = resolvedLexical;
  try {
    fs.statSync(entryPath);
    realTarget = realpathSyncNative(entryPath);
  } catch {
    broken = true;
  }

  const targetToCheck = broken ? resolvedLexical : realTarget;
  if (isPathInside(libSkillsDir, targetToCheck) && !pathsEqual(libSkillsDir, targetToCheck)) {
    return { isLibraryLink: true, broken, target: rawTarget, resolvedTarget: targetToCheck };
  }
  return { isLibraryLink: false, broken, target: rawTarget };
}

/**
 * Determine whether an arbitrary entry in a target folder is managed by orca-skill
 * for the given libraryRoot (either a symlink into `<lib>/skills/` or a mirror
 * directory carrying our ownership marker pointing into `<lib>/skills/`).
 */
function inspectManagedTargetEntry(workspace, libraryRoot, target, entryName) {
  const entryPath = path.join(workspace, target.dir, entryName);
  // Entries seen through an aliased folder belong to its primary folder; never touch them here.
  if (findTargetDirAlias(workspace, target.dir) !== null) {
    return { managed: false, path: entryPath, alias: true };
  }
  const mode = effectiveTargetMode(workspace, target.dir, target.mode);
  const symCheck = isSymlinkIntoLibrary(entryPath, libraryRoot);
  if (symCheck.isLibraryLink) {
    return {
      managed: true,
      isMirror: false,
      legacySymlink: mode === 'mirror',
      // A mirror folder that is shared with another target folder (see effectiveTargetMode): a
      // symlink into the library there may be one the user made by hand, so a scan of unrecorded
      // entries (doctor, the clean-up of global folders) must not treat it as ours. Entries that
      // are recorded are migrated through inspectLink, which does not need this flag.
      sharedFolderSymlink: mode === 'mirror' && isSharedFolder(workspace, target.dir),
      broken: symCheck.broken || mode === 'mirror',
      userModified: false,
      mode,
      path: entryPath,
    };
  }

  if (mode !== 'mirror') {
    return { managed: false };
  }

  let lst;
  try {
    lst = fs.lstatSync(entryPath);
  } catch {
    return { managed: false };
  }
  if (!lst.isDirectory() || lst.isSymbolicLink()) {
    return { managed: false };
  }

  const markerRes = readMirrorMarker(entryPath);
  if (!markerRes.valid) {
    return { managed: false };
  }

  const libSkillsDir = canonicalPath(getLibrarySkillsDir(libraryRoot));
  const markerLibCanonical = canonicalPath(markerRes.marker.library);
  if (
    markerRes.marker.skill !== entryName ||
    !isPathInside(libSkillsDir, markerLibCanonical) ||
    pathsEqual(libSkillsDir, markerLibCanonical)
  ) {
    return { managed: false };
  }

  // Run full mirror inspection under marker's skill name to check user modifications / broken state
  const info = inspectMirrorLink(workspace, libraryRoot, target.dir, entryName);
  return {
    managed: true,
    isMirror: true,
    legacySymlink: false,
    broken: info.status === 'broken',
    userModified: Boolean(info.userModified),
    hardlinked: info.hardlinked,
    detail: info.detail,
    mode: 'mirror',
    path: entryPath,
  };
}

function inspectGlobalLink(homeDir, libraryRoot, gTarget, skillName) {
  // Folders that are one physical folder with a mirror folder hold mirrors (see effectiveTargetMode).
  if (effectiveTargetMode(homeDir, gTarget.relDir, gTarget.mode) === 'mirror') {
    return inspectMirrorLink(homeDir, libraryRoot, gTarget.relDir, skillName);
  }
  return inspectSymlinkLink(homeDir, libraryRoot, gTarget.relDir, skillName);
}

/** Folders `agents` would use in an ordinary project but not here, see dirsForAgentsIn. */
function redundantDirsFor(baseDir, agents) {
  const used = dirsForAgentsIn(baseDir, agents);
  return dirsForAgents(agents).filter((dir) => !used.has(dir));
}

/**
 * Second copies (made before 1.3.4) that may be deleted: our own, unedited, and only while the
 * skill really is in the folder the agent reads instead.
 */
function redundantCopies(workspace, libraryRoot, skillName, agents) {
  return redundantDirsFor(workspace, agents).flatMap((dir) => {
    const info = inspectLink(workspace, libraryRoot, dir, skillName);
    if (info.alias || !info.owned || info.userModified) return [];
    const { status } = inspectLink(workspace, libraryRoot, '.agents/skills', skillName);
    return status === 'linked' || status === 'broken' ? [{ dir, info }] : [];
  });
}

/**
 * Whether the disk gives agent `id` the skill: its folder holds our entry, or a copy of ours the
 * user edited. A failed write, or a stranger's folder of the same name, does not count.
 */
function agentHasSkill(workspace, libraryRoot, skillName, id) {
  // Antigravity reads either of its two folders.
  const dirs = id === 'antigravity' ? ['.agent/skills', '.agents/skills'] : dirsForAgents([id]);
  return dirs.some((dir) => {
    let info = inspectLink(workspace, libraryRoot, dir, skillName);
    if (info.alias) info = inspectLink(workspace, libraryRoot, info.aliasOf, skillName);
    return Boolean(info.owned || info.userModified);
  });
}

/**
 * Those of `agents` whose folder still holds an entry of ours. After a removal that only partly
 * worked (a file was open), this is what the project record must say, so that it matches the disk
 * and the same command can simply be run again.
 */
function agentsStillLinked(workspace, libraryRoot, skillName, agents) {
  return normalizeAgents(agents.filter((id) => agentHasSkill(workspace, libraryRoot, skillName, id)));
}

/**
 * Safely remove an entry previously verified as owned & unmodified.
 */
function removeManagedEntry(entryPath, { isMirror, legacySymlink }) {
  const lst = fs.lstatSync(entryPath);
  if (isMirror && !legacySymlink) {
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new Error('mirror target changed to non-directory');
    }
    removeMirrorDirectory(entryPath);
  } else {
    if (!lst.isSymbolicLink()) {
      throw new Error('target changed to non-symlink');
    }
    unlinkSyncSafe(entryPath);
  }
}

/**
 * Keep only the sync errors that belong to the command that triggered a full global sync.
 *
 * A full sync re-checks every global skill. A LINK_CONFLICT about some *other* skill (for example
 * one that rewrote its own ~/.agents/skills mirror while updating itself) is state that already
 * existed before this command ran. Counting it as this command's failure made `remove` report
 * ok:false after the skill was already in .trash/, so the panel kept showing the deleted card.
 * Those conflicts stay listed in `globalSync.conflicts`; only real errors (IO_ERROR etc.) and
 * conflicts about `name` itself still fail the command.
 */
function dropUnrelatedConflicts(errors, name) {
  return errors.filter((e) => e.code !== 'LINK_CONFLICT' || e.name === name);
}

/**
 * Synchronize global skills in the 3 global user-level directories and clean up
 * project-level enablement of now-global skills in registered workspaces.
 */
function syncGlobalSkills(libraryRoot, homeDir, metaData, { extraWorkspaces = [], onlyName, ensureOnly = false, cleanWorkspaces = !onlyName } = {}) {
  const globalCategories = getGlobalCategoriesFromMeta(metaData);
  const candidates = onlyName ? [onlyName] : Array.from(readLibrarySkills(libraryRoot).keys());
  const desiredNames = candidates
    .filter((name) => globalTargetsFor(metaData, name).length > 0)
    .sort(cmpAscii);
  const desiredSet = new Set(desiredNames);

  const linked = [];
  const removed = [];
  const conflicts = [];
  const workspacesCleaned = [];
  const errors = [];

  // 1. Ensure links/mirrors in the selected global dirs for every desired global skill
  for (const name of desiredNames) {
    const expectedTarget = canonicalPath(getExpectedSkillDir(libraryRoot, name));
    const gTargets = globalTargetsFor(metaData, name);
    for (const gTarget of gTargets) {
      // Inspected one by one: global folders that are one physical folder share their entries, so
      // what an earlier target just created must not be created again for the next one.
      const info = inspectGlobalLink(homeDir, libraryRoot, gTarget, name);
      const targetDirAbs = path.join(homeDir, gTarget.relDir);

      if (info.status === 'linked') {
        continue;
      }

      if (info.status === 'missing') {
        try {
          // `info.mode`: the folder holds mirrors when it is one folder with a mirror folder.
          if (info.mode === 'mirror') {
            const created = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
            linked.push({
              name,
              dir: gTarget.key,
              mode: 'mirror',
              hardlinked: created.hardlinked,
              path: created.path,
            });
          } else {
            fs.mkdirSync(targetDirAbs, { recursive: true });
            fs.symlinkSync(expectedTarget, info.path, 'dir');
            linked.push({
              name,
              dir: gTarget.key,
              mode: 'symlink',
              path: info.path,
            });
          }
        } catch (err) {
          const isConflict = err && (err.code === 'EEXIST' || err.code === 'ENOTDIR');
          if (isConflict) {
            conflicts.push({ name, dir: gTarget.key, path: info.path, detail: err.message });
            errors.push(
              makeError('LINK_CONFLICT', `Global conflict for "${name}" at ${info.path}: ${err.message}`, {
                name,
                path: info.path,
              })
            );
          } else {
            errors.push(
              makeError('IO_ERROR', `Failed to link global skill "${name}" at ${info.path}: ${err.message}`, {
                name,
                path: info.path,
              })
            );
          }
        }
        continue;
      }

      if (info.status === 'broken' && info.owned && !info.userModified) {
        try {
          if (info.mode === 'mirror') {
            const synced = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
            linked.push({
              name,
              dir: gTarget.key,
              mode: 'mirror',
              hardlinked: synced.hardlinked,
              path: synced.path,
            });
          } else {
            fs.unlinkSync(info.path);
            fs.symlinkSync(expectedTarget, info.path, 'dir');
            linked.push({
              name,
              dir: gTarget.key,
              mode: 'symlink',
              path: info.path,
            });
          }
        } catch (err) {
          errors.push(
            ioError(`Failed to repair global ${info.mode} for "${name}" at ${info.path}`, err, {
              name,
              path: info.path,
            })
          );
        }
        continue;
      }

      // Foreign entry or user-modified mirror: NEVER touch, report conflict
      conflicts.push({ name, dir: gTarget.key, path: info.path, detail: info.detail || info.status });
      errors.push(
        makeError(
          'LINK_CONFLICT',
          `Global conflict for "${name}" at ${info.path} (${info.detail || info.status}); left untouched`,
          { name, path: info.path }
        )
      );
    }
  }

  // 2. Remove OUR OWN global entries that are no longer desired (never touch foreign entries!)
  for (const gTarget of ensureOnly ? [] : ALL_GLOBAL_TARGETS) {
    const dirPath = path.join(homeDir, gTarget.relDir);
    let dirents;
    try {
      dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      if (onlyName && onlyName !== d.name) continue;
      if (desiredSet.has(d.name) && isGlobalEntryWanted(homeDir, gTarget, d.name, globalTargetsFor(metaData, d.name))) continue;

      const check = inspectManagedTargetEntry(
        homeDir,
        libraryRoot,
        { dir: gTarget.relDir, mode: gTarget.mode },
        d.name
      );
      if (!check.managed) continue;
      // A symlink into the library in a folder that is a mirror folder only because it is shared may
      // be the user's own, and no global category records it any more: leave it alone.
      if (check.sharedFolderSymlink) continue;

      if (check.userModified) {
        conflicts.push({
          name: d.name,
          dir: gTarget.key,
          path: check.path,
          detail: check.detail || 'mirror modified by user',
        });
        errors.push(
          makeError(
            'LINK_CONFLICT',
            `Left user-modified global mirror untouched at ${check.path} (${check.detail || 'mirror modified by user'})`,
            { name: d.name, path: check.path }
          )
        );
        continue;
      }

      try {
        removeManagedEntry(check.path, { isMirror: check.isMirror, legacySymlink: check.legacySymlink });
        removed.push({
          name: d.name,
          dir: gTarget.key,
          mode: check.mode,
          path: check.path,
        });
      } catch (err) {
        errors.push(
          ioError(`Failed to remove global managed entry ${check.path}`, err, {
            name: d.name,
            path: check.path,
          })
        );
      }
    }
  }

  // 3. Clean up project-level enablement of now-global skills in registered workspaces.
  //
  // Only skills whose global entries are really in place in *every* global folder are cleaned.
  // A global folder can already hold a foreign entry with the same name (for example the user's
  // own ~/.claude/skills/<name>); step 1 then reports a conflict and leaves it alone. Cleaning the
  // workspace anyway removed the library version there while nothing global replaced it, and the
  // skill could not be re-enabled per workspace either (SKILL_IS_GLOBAL) (v1.0.0 review A#5).
  // With `onlyName` only that skill is a candidate, so `cleanWorkspaces` touches no other.
  const fullyGlobal = desiredNames.filter((name) =>
    cleanWorkspaces && isSkillGlobal(metaData, name) && GLOBAL_TARGETS.every((gTarget) => inspectGlobalLink(homeDir, libraryRoot, gTarget, name).status === 'linked')
  );
  const homeReal = realpathOrNull(homeDir);
  if (fullyGlobal.length > 0) {
    const regRes = readWorkspaceRegistry(libraryRoot, { pruneWrite: true });
    if (!regRes.ok) {
      errors.push(regRes.error);
    } else {
      const wsSet = new Set(regRes.workspaces);
      for (const extraWs of extraWorkspaces) {
        if (!extraWs) continue;
        try {
          if (fs.statSync(extraWs).isDirectory()) {
            wsSet.add(fs.realpathSync(extraWs));
          }
        } catch {
          // ignore non-existent extra workspace
        }
      }
      const workspacesToCheck = Array.from(wsSet).sort(cmpAscii);

      for (const wsPath of workspacesToCheck) {
        let wsIsDir = false;
        try {
          wsIsDir = fs.statSync(wsPath).isDirectory();
        } catch {
          wsIsDir = false;
        }
        if (!wsIsDir) continue;
        // A workspace opened at the home folder has the global folders as its own target
        // folders; "cleaning" it would delete the global entries just created.
        if (homeReal !== null && pathsEqual(canonicalPath(wsPath), homeReal)) continue;

        const wsRec = readRecord(wsPath);
        if (!wsRec.ok) {
          errors.push(wsRec.error);
          continue;
        }

        const nextEnabled = cloneEnabledMap(wsRec.record.enabled);
        const cleanedSkills = [];
        let recordChanged = false;
        let linksRemoved = false;

        for (const skillName of fullyGlobal) {
          const inRecord = Object.prototype.hasOwnProperty.call(nextEnabled, skillName);
          let removedAnyLink = false;
          let removalFailed = false;

          // A project copy the user edited needs their decision first (disable --modified). Until
          // then the whole skill stays as it is here: clearing only the record used to orphan
          // the edited folder.
          const infos = TARGETS.map((target) => ({ target, info: inspectLink(wsPath, libraryRoot, target, skillName) }));
          const edited = infos.filter(({ info }) => info.userModified && !info.alias);
          for (const { info } of edited) {
            errors.push(
              makeError(
                'LINK_CONFLICT',
                `Left user-modified project mirror untouched at ${info.path} (${info.detail || 'mirror modified by user'})`,
                { name: skillName, path: info.path }
              )
            );
          }
          if (edited.length > 0) continue;

          for (const { target, info } of infos) {
            if (info.status === 'missing') continue;

            if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
              try {
                removeManagedEntry(info.path, {
                  isMirror: info.mode === 'mirror',
                  legacySymlink: Boolean(info.legacySymlink),
                });
                removedAnyLink = true;
                linksRemoved = true;
              } catch (err) {
                removalFailed = true;
                errors.push(
                  ioError(`Failed to remove project link ${info.path}`, err, {
                    name: skillName,
                    path: info.path,
                  })
                );
              }
            }
          }

          if (inRecord) {
            // Copies that could not be removed stay recorded; the next sync tries them again.
            const left = removalFailed ? agentsStillLinked(wsPath, libraryRoot, skillName, nextEnabled[skillName]) : [];
            if (left.length > 0) nextEnabled[skillName] = left;
            else delete nextEnabled[skillName];
            recordChanged = true;
          }

          if (inRecord || removedAnyLink) {
            cleanedSkills.push(skillName);
          }
        }

        if (cleanedSkills.length > 0) {
          if (recordChanged || wsRec.exists) {
            try {
              writeRecord(wsPath, nextEnabled);
            } catch (err) {
              errors.push(makeError('IO_ERROR', `Failed to write ${wsRec.path}: ${err.message}`, { path: wsRec.path }));
            }
          }
          if (linksRemoved || recordChanged) {
            try {
              updateGitExclude(wsPath, libraryRoot);
            } catch (err) {
              errors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude in ${wsPath}: ${err.message}`));
            }
          }
          workspacesCleaned.push({ workspace: wsPath, skills: cleanedSkills });
        }
      }
    }
  }

  return {
    globalCategories,
    linked,
    removed,
    conflicts,
    workspacesCleaned,
    errors,
  };
}

function serializeLinkInfo(info, action) {
  const obj = { status: info.status, mode: info.mode || 'symlink', path: info.path };
  if (info.hardlinked !== undefined) obj.hardlinked = info.hardlinked;
  // Lets the panel offer "trash" / "keep" instead of parsing `detail`.
  if (info.userModified) obj.userModified = true;
  // An alias folder: the folder it is the same as. It shows that folder's state, not its own.
  if (info.aliasOf !== undefined) obj.aliasOf = info.aliasOf;
  if (info.possibleLeftover) obj.possibleLeftover = true;
  if (action !== undefined) obj.action = action;
  if (info.target !== undefined) obj.target = info.target;
  if (info.detail !== undefined) obj.detail = info.detail;
  return obj;
}

// ---------------------------------------------------------------------------
// Git info/exclude management
// ---------------------------------------------------------------------------

function runGit(workspace, args) {
  try {
    return execFileSync('git', ['-C', workspace, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Roots of the other worktrees of the repository `workspace` belongs to (excluding the one at
 * `ownToplevelReal`). Empty when git is unavailable or there is only one worktree.
 */
function listOtherWorktreeRoots(workspace, ownToplevelReal) {
  const out = runGit(workspace, ['worktree', 'list', '--porcelain']);
  if (!out) return [];
  const roots = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.startsWith('worktree ')) continue;
    const root = canonicalPath(line.slice('worktree '.length));
    if (!pathsEqual(root, ownToplevelReal)) roots.push(root);
  }
  return roots;
}

/**
 * Whether an info/exclude entry written by updateGitExclude (`/<ws>/.orca-skills.json` or
 * `/<ws>/<target dir>/<skill>`) still names something managed by orca-skill under `root`.
 */
function isExcludeEntryInUse(root, entry, libraryRoot) {
  const rel = entry.slice(1);
  if (rel === RECORD_FILENAME || rel.endsWith(`/${RECORD_FILENAME}`)) {
    return fs.existsSync(path.join(root, rel));
  }
  const slash = rel.lastIndexOf('/');
  if (slash < 0) return false;
  const dirPart = rel.slice(0, slash);
  const name = rel.slice(slash + 1);
  for (const target of TARGETS) {
    if (dirPart !== target.dir && !dirPart.endsWith(`/${target.dir}`)) continue;
    const wsRel = dirPart.slice(0, dirPart.length - target.dir.length);
    try {
      if (inspectManagedTargetEntry(path.join(root, wsRel), libraryRoot, target, name).managed) return true;
    } catch {
      // unreadable entry: treat as not in use
    }
  }
  return false;
}

function updateGitExclude(workspace, libraryRoot) {
  const inside = runGit(workspace, ['rev-parse', '--is-inside-work-tree']);
  if (inside !== 'true') {
    return { updated: false, path: null, entries: [] };
  }

  const toplevelRaw = runGit(workspace, ['rev-parse', '--show-toplevel']);
  const excludeRelOrAbs = runGit(workspace, ['rev-parse', '--git-path', 'info/exclude']);
  if (!toplevelRaw || !excludeRelOrAbs) {
    return { updated: false, path: null, entries: [] };
  }

  const excludePath = path.resolve(workspace, excludeRelOrAbs);
  const toplevelReal = canonicalPath(toplevelRaw);
  const workspaceReal = canonicalPath(workspace);
  const relFromTop = path.relative(toplevelReal, workspaceReal);
  if (relFromTop.startsWith('..') || path.isAbsolute(relFromTop)) {
    return { updated: false, path: null, entries: [] };
  }

  const prefix = relFromTop ? `/${toPosixPath(relFromTop)}/` : '/';
  const entries = [];

  // Always list /.orca-skills.json when managing excludes
  entries.push(`${prefix}${RECORD_FILENAME}`);

  // Collect every managed entry (symlink or mirror dir) we own across all target folders
  const ownedLinks = [];
  for (const target of TARGETS) {
    const dirPath = path.join(workspace, target.dir);
    let dirents;
    try {
      dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      if (d.name.startsWith('.')) {
        // Still being deleted (a file in it was open): it must not end up in a commit meanwhile.
        if (isMirrorLeftover(libraryRoot, dirPath, d.name)) ownedLinks.push(`${prefix}${target.dir}/${d.name}`);
        continue;
      }
      const check = inspectManagedTargetEntry(workspace, libraryRoot, target, d.name);
      if (check.managed) {
        ownedLinks.push(`${prefix}${target.dir}/${d.name}`);
      }
    }
  }
  ownedLinks.sort(cmpAscii);
  entries.push(...ownedLinks);

  // Read existing info/exclude (if any)
  let existing = '';
  let existingMode;
  try {
    const st = fs.statSync(excludePath);
    existingMode = st.mode;
    existing = fs.readFileSync(excludePath, 'utf8');
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      throw err;
    }
  }

  const lines = existing === '' ? [] : existing.split(/\r?\n/);
  // Remove single trailing empty element produced by trailing newline
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const beginIdx = lines.indexOf(GIT_EXCLUDE_BEGIN);
  const endIdx = beginIdx >= 0 ? lines.indexOf(GIT_EXCLUDE_END, beginIdx + 1) : -1;

  // Linked worktrees of one repository share a single info/exclude (`--git-path info/exclude`
  // resolves to the common git dir), and the patterns are relative to each worktree's root. The
  // block used to be rebuilt from *this* worktree only, so enabling a skill in worktree B dropped
  // the entries worktree A needed, and A's symlinks and mirror copies showed up as untracked
  // files that an agent's `git add -A` would commit (v1.0.0 review A#2). Entries from the old
  // block are therefore kept while some worktree of the repository still has them.
  if (beginIdx >= 0 && endIdx > beginIdx) {
    const oldEntries = lines.slice(beginIdx + 1, endIdx);
    const mine = new Set(entries);
    const otherRoots = listOtherWorktreeRoots(workspace, toplevelReal);
    const kept = [];
    for (const entry of oldEntries) {
      if (!entry.startsWith('/') || mine.has(entry)) continue;
      if (otherRoots.some((root) => isExcludeEntryInUse(root, entry, libraryRoot))) {
        kept.push(entry);
      }
    }
    if (kept.length > 0) {
      const all = [...new Set([...entries, ...kept])];
      const records = all.filter((e) => e.endsWith(`/${RECORD_FILENAME}`)).sort(cmpAscii);
      const links = all.filter((e) => !e.endsWith(`/${RECORD_FILENAME}`)).sort(cmpAscii);
      entries.length = 0;
      entries.push(...records, ...links);
    }
  }

  const managedBlock = [GIT_EXCLUDE_BEGIN, ...entries, GIT_EXCLUDE_END].join('\n');

  let nextContent;
  if (beginIdx >= 0 && endIdx > beginIdx) {
    const before = lines.slice(0, beginIdx);
    const after = lines.slice(endIdx + 1);
    const combined = [...before, managedBlock, ...after];
    nextContent = combined.join('\n') + '\n';
  } else {
    const trimmed = [...lines];
    while (trimmed.length > 0 && trimmed[trimmed.length - 1] === '') {
      trimmed.pop();
    }
    if (trimmed.length > 0) {
      nextContent = trimmed.join('\n') + '\n\n' + managedBlock + '\n';
    } else {
      nextContent = managedBlock + '\n';
    }
  }

  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  writeFileAtomic(excludePath, nextContent, existingMode);

  return { updated: true, path: excludePath, entries };
}

// ---------------------------------------------------------------------------
// Command implementations
// ---------------------------------------------------------------------------

const LOCAL_COMMANDS = ['discover', 'ignore-local', 'import-local', 'clear-global'];

function localTree(dir) {
  const scan = scanImportSource(fs.realpathSync(dir));
  if (!scan.ok) throw new Error(scan.error.message);
  const hash = crypto.createHash('sha256');
  let modified = 0;
  for (const entry of scan.entries) {
    const { relPath, type, linkTarget, srcPath } = entry;
    if (type === 'file') modified = Math.max(modified, fs.statSync(srcPath).mtimeMs);
    hash.update(JSON.stringify([relPath, type, linkTarget, type === 'file' ? sha256File(srcPath) : null]));
  }
  return { hash: hash.digest('hex'), modified, entries: scan.entries };
}

// The desktop app updates these directories itself. A remote host may only
// have this standalone CLI, so keep a snapshot for machines without Orca.
function orcaBundledNames() {
  const candidates = new Set();
  for (const exe of [process.env.ORCA_CLI_COMMAND, process.execPath]) {
    if (!exe || !path.isAbsolute(exe)) continue;
    const base = path.dirname(realpathOrNull(exe) || exe);
    for (const root of [base, path.dirname(base), path.resolve(base, '../..')]) {
      candidates.add(path.join(root, 'resources'));
      if (path.basename(root).toLowerCase() === 'resources') candidates.add(root);
      if (path.basename(root) === 'Contents') candidates.add(path.join(root, 'Resources'));
    }
  }
  if (process.platform === 'linux') candidates.add('/opt/Orca/resources');
  if (IS_WINDOWS) {
    for (const base of [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles]) {
      if (base) candidates.add(path.join(base, 'Orca', 'resources'));
    }
  }
  for (const dir of candidates) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'skills/current-manifest.json'), 'utf8'));
      const names = manifest.skills.map((skill) => skill.name);
      if (names.length && names.every(isValidSkillName)) return new Set(names);
    } catch {
      // Missing installation or incomplete update. Try the next location.
    }
  }
  return new Set([
    'jira-tickets', 'linear-tickets', 'orca-cli', 'orca-computer-use', 'orca-emulator',
    'orca-emulator-android', 'orca-jira', 'orca-linear', 'orca-per-workspace-env',
    'orca-plugin-authoring', 'orchestration',
  ]);
}

// An Orca Bot: Orca writes its bot.json and links .claude/skills and .agents/skills to <bot>/skills.
// All of it is required, so a project that merely links those two folders together is not one.
// Returns the real <bot>/skills folder, or null.
function botSkillsDir(workspace) {
  try {
    const bot = JSON.parse(fs.readFileSync(path.join(workspace, 'bot.json'), 'utf8'));
    if (typeof bot?.id !== 'string' || typeof bot.agent !== 'string') return null;
    const folder = path.join(workspace, 'skills');
    if (!fs.lstatSync(folder).isDirectory()) return null;
    const own = fs.realpathSync(folder);
    const linked = ['.claude/skills', '.agents/skills'].every((dir) => {
      const real = realpathOrNull(path.join(workspace, dir));
      return real !== null && pathsEqual(real, own);
    });
    return linked ? own : null;
  } catch {
    return null;
  }
}

function discoverLocal({ home, workspace, library }, meta) {
  const groups = new Map();
  const bundled = orcaBundledNames();
  const botSkills = botSkillsDir(workspace);
  // entry path -> { scope, source } of what was found there (source null: not offered).
  const seen = new Map();
  const libraryReal = canonicalPath(library);
  const skillsReal = canonicalPath(getLibrarySkillsDir(library));
  for (const [scope, root, targets] of [['global', home, ALL_GLOBAL_TARGETS], ['workspace', workspace, TARGETS]]) {
    for (const t of targets) {
      const folder = path.join(root, t.relDir || t.dir);
      const real = realpathOrNull(folder);
      if (!real || isPathInside(libraryReal, real) || isPathInside(skillsReal, real)) continue;
      let entries;
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const d of entries) {
        const name = d.name;
        const linked = d.isSymbolicLink();
        if ((!linked && !d.isDirectory()) || name.startsWith('.') || !isValidSkillName(name)) continue;
        const entry = path.join(real, name);
        const agents = t.agents.map((a) => a === 'Claude Code' ? 'Claude' : a);
        const earlier = seen.get(entry);
        if (earlier) {
          // Two targets are one folder (a Bot's .claude/skills and .agents/skills): the one entry
          // serves the agents of both, so it keeps a placement for each. Across scopes (a home
          // folder opened as a workspace) the first find stands.
          if (earlier.source && earlier.scope === scope) {
            const first = earlier.source.placements.find((p) => p.entry === entry);
            earlier.source.placements.push({ ...first, target: t.id, folder: t.key || t.dir, agents });
            earlier.source.agents = [...new Set([...earlier.source.agents, ...agents])];
          }
          continue;
        }
        const found = { scope, source: null };
        seen.set(entry, found);
        const dir = linked ? realpathOrNull(entry) : entry;
        if (!dir || isPathInside(libraryReal, dir) || isPathInside(skillsReal, dir) ||
            isPathInside(dir, libraryReal) || isPathInside(dir, skillsReal)) continue;

        // One content choice per physical tree. Keep each consumer separately
        // so a global alias never widens the workspace agent set, or vice versa.
        const placement = { scope, target: t.id, folder: t.key || t.dir, agents, entry, linked };
        const row = groups.get(name) || { name, sources: [] };
        const source = row.sources.find((s) => pathsEqual(s.path, dir));
        if (source) {
          found.source = source;
          source.placements.push(placement);
          source.agents = [...new Set([...source.agents, ...agents])];
          if (!linked) {
            source.folder = placement.folder;
            source.target = placement.target;
          }
          continue;
        }
        const file = path.join(dir, 'SKILL.md');
        let stat;
        try {
          stat = fs.lstatSync(file, { throwIfNoEntry: false });
        } catch {
          continue;
        }
        if (!stat?.isFile()) continue;
        const marker = readMirrorMarker(dir);
        // A modified mirror still belongs to doctor. Never adopt it as a new original.
        if (marker.valid && marker.marker.skill === name &&
            isPathInside(skillsReal, canonicalPath(marker.marker.library))) continue;
        let description = '';
        try {
          // Avoid reading a large Markdown body on every panel refresh.
          const fd = fs.openSync(file, 'r');
          try {
            const buf = Buffer.alloc(Math.min(stat.size, 65536));
            const length = fs.readSync(fd, buf);
            description = parseSkillFrontmatter(buf.toString('utf8', 0, length)).description;
          } finally {
            fs.closeSync(fd);
          }
        } catch {
          row.blocked = 'invalid';
        }
        found.source = {
          scope, target: t.id, folder: placement.folder, path: dir, agents,
          description, modified: stat.mtimeMs, placements: [placement],
        };
        row.sources.push(found.source);
        groups.set(name, row);
        if (marker.exists) row.blocked = 'marker';
      }
    }
  }

  for (const row of groups.values()) {
    const { name, sources } = row;
    const dest = getExpectedSkillDir(library, name);
    try {
      const existing = fs.lstatSync(dest, { throwIfNoEntry: false });
      if (existing && (!existing.isDirectory() || !fs.lstatSync(path.join(dest, 'SKILL.md'), { throwIfNoEntry: false })?.isFile())) {
        row.blocked = 'invalid';
      } else if (existing) {
        row.libraryHash = localTree(dest).hash;
      }
      // Ordinary singletons need only their frontmatter. Hash on collisions or
      // when comparing with a previous ignore decision, including script edits.
      for (const source of sources) {
        const ignored = meta.ignoredLocal?.[source.path];
        if (existing || sources.length > 1 || ignored) {
          const { hash, modified } = localTree(source.path);
          Object.assign(source, { hash, modified, ignored: ignored === hash });
        }
      }
      sources.sort((a, b) => b.modified - a.modified);
      // The Bot's own: stored in <bot>/skills and not reached from a global folder. The panel does
      // not prompt about these.
      for (const source of sources) {
        if (botSkills && pathsEqual(path.dirname(source.path), botSkills) &&
            source.placements.every((p) => p.scope === 'workspace')) source.botOwn = true;
      }
      // Turned off globally: importing would move a global original with nothing put back in its
      // place. A copy a global folder reaches, directly or through a link, stays where it is.
      if (isSkillGlobalOff(meta, name)) {
        for (const source of sources) {
          if (source.placements.some((p) => p.scope === 'global')) source.blocked = 'global-off';
        }
      }
      const usable = sources.filter((s) => !s.blocked);
      if (!usable.length) row.blocked = 'global-off';
      row.differs = new Set(usable.map((s) => s.hash)).size > 1;
      row.category = !!existing && isSkillGlobal(meta, name);
      row.libraryStatus = !existing ? 'missing' :
        usable.every((s) => s.hash === row.libraryHash) ? 'same' : 'different';
      if (row.category && row.libraryStatus === 'different') row.blocked = 'category';
    } catch {
      row.blocked = 'invalid';
    }
    if (bundled.has(name) || sources.some((s) => bundled.has(path.basename(s.path)))) row.blocked = 'orca';
    row.description = sources[0].description;
    row.ignored = sources.every((s) => s.ignored);
    // Never accept a caller-supplied filesystem path. Bind the choice to the
    // sources, ordering and library version the user actually saw.
    row.revision = sha256String(JSON.stringify(row));
  }
  return [...groups.values()].sort((a, b) => cmpAscii(a.name, b.name));
}

function adoptLocal(ctx, meta, row, index) {
  const { workspace, library, home } = ctx;
  const { name, sources } = row;
  const main = sources[index];
  if (row.blocked === 'orca') throw new Error('Bundled skill maintained by Orca');
  if (row.blocked === 'global-off' || main?.blocked === 'global-off') {
    throw new Error(`"${name}" is turned off globally: make it global again (global skill ${name} on) before importing from a global folder`);
  }
  if (row.blocked || !Number.isInteger(index) || !main || main.ignored) throw new Error('Unavailable source');
  const active = sources.filter((s) => !s.ignored && !s.blocked);
  const placements = active.flatMap((s) => s.placements);
  const dest = getExpectedSkillDir(library, name);
  const plan = localTree(main.path);
  if (main.hash && main.hash !== plan.hash) throw new Error('Source changed');
  const replace = row.libraryHash !== plan.hash;
  const previous = meta.skills[name] || {};
  const ids = new Set(previous.globalTargets || []);
  for (const s of placements) {
    if (s.scope === 'global' && !(row.category && GLOBAL_TARGETS.some((t) => t.id === s.target))) ids.add(s.target);
  }
  const next = { ...meta, skills: { ...meta.skills, [name]: { ...previous, globalTargets: [...ids] } } };
  const projects = new Map();
  const projectSources = placements.filter((s) => s.scope === 'workspace');
  if (!row.category) {
    const reg = readWorkspaceRegistry(library, { pruneWrite: false });
    if (!reg.ok) throw new Error(reg.error.message);
    // A replacement must also refresh existing copies in other projects.
    for (const ws of new Set([workspace, ...(replace && row.libraryHash ? reg.workspaces : [])])) {
      const rec = readRecord(ws);
      if (!rec.ok) throw new Error(rec.error.message);
      const agents = [...(rec.record.enabled[name] || [])];
      if (ws === workspace) {
        for (const s of projectSources) agents.push(...AGENTS.filter((a) => s.agents.includes(a.label)).map((a) => a.id));
      }
      if (agents.length) projects.set(ws, { rec, agents: normalizeAgents(agents) });
    }
  }

  // Keep originals recoverable until the last enable and metadata write succeed.
  const undo = [];
  const removeCreated = [];
  const cleanup = [];
  const trash = [];
  const token = crypto.randomBytes(12).toString('hex');
  const stage = path.join(getLibrarySkillsDir(library), '.local-' + token);
  function move(from, to) {
    renameDirSync(from, to);
    undo.push(() => {
      if (fs.lstatSync(from, { throwIfNoEntry: false })) throw new Error('Restore manually from ' + to);
      fs.renameSync(to, from);
    });
  }
  function preserve(dir) {
    const item = allocateTrashPath(library, name, formatTimestamp());
    try {
      move(dir, item.path);
    } catch (err) {
      if (err.code !== 'EXDEV') throw err;
      const backup = path.join(path.dirname(dir), '.local-' + token);
      move(dir, backup);
      // A failed cross-volume copy is never visible as a restorable skill.
      const partial = path.join(getTrashRoot(library), '.copy-' + token);
      undo.push(() => fs.rmSync(partial, { recursive: true, force: true }));
      fs.cpSync(backup, partial, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
      if (localTree(backup).hash !== localTree(partial).hash) throw new Error('Trash copy verification failed');
      move(partial, item.path);
      cleanup.push(backup);
    }
    trash.push({ ...item, libraryCopy: dir === dest });
  }
  function prepare(root, target) {
    const t = { dir: target.relDir || target.dir, mode: target.mode };
    const entry = path.join(root, t.dir, name);
    if (isPathInside(canonicalPath(library), canonicalPath(path.dirname(entry)))) {
      throw new Error('Agent folder resolves inside the library: ' + entry);
    }
    const check = inspectManagedTargetEntry(root, library, t, name);
    if (check.managed && check.userModified) throw new Error('Modified mirror: ' + entry);
    if (check.managed) {
      const backup = retiredMirrorPath(entry);
      move(entry, backup);
      cleanup.push(backup);
    } else if (fs.lstatSync(entry, { throwIfNoEntry: false })) {
      return;
    }
    // Check ownership while the new library tree is still in place.
    removeCreated.push(() => {
      const created = inspectManagedTargetEntry(root, library, t, name);
      if (created.managed && !created.userModified) removeManagedEntry(created.path, created);
    });
  }
  try {
    if (replace) {
      fs.mkdirSync(getLibrarySkillsDir(library), { recursive: true });
      fs.mkdirSync(stage);
      undo.push(() => fs.rmSync(stage, { recursive: true, force: true }));
      for (const e of plan.entries) {
        const out = path.join(stage, e.relPath);
        if (e.type === 'dir') fs.mkdirSync(out, { mode: e.mode });
        else if (e.type === 'file') fs.copyFileSync(e.srcPath, out);
        else fs.symlinkSync(e.linkTarget, out);
      }
      if (localTree(stage).hash !== plan.hash) throw new Error('Staged skill differs from source');
    }
    for (const s of active) {
      if (!fs.lstatSync(s.path).isDirectory() || localTree(s.path).hash !== (s.hash || plan.hash)) throw new Error('Source changed');
      for (const link of s.placements.filter((p) => p.linked)) {
        const target = realpathOrNull(link.entry);
        if (!target || !pathsEqual(target, s.path) || !fs.lstatSync(link.entry).isSymbolicLink()) {
          throw new Error('Source link changed: ' + link.entry);
        }
      }
    }
    // Rename links before moving their referents. Undo then restores the real
    // folder first and the exact original relative links last. If every entry
    // is a link, its external target belongs to somebody else and stays put.
    // A link reached through two targets (one folder) is one link: move it once.
    for (const link of new Map(placements.filter((p) => p.linked).map((p) => [p.entry, p])).values()) {
      const backup = path.join(path.dirname(link.entry), '.link-' + token);
      move(link.entry, backup);
      cleanup.push(backup);
    }
    for (const s of active) {
      if (s.placements.some((p) => !p.linked)) preserve(s.path);
    }
    for (const t of globalTargetsFor(next, name)) prepare(home, t);
    for (const [ws] of projects) {
      for (const t of TARGETS) {
        if (!inspectLink(ws, library, t, name).alias) prepare(ws, t);
      }
    }
    if (replace) {
      if (row.libraryHash) {
        if (localTree(dest).hash !== row.libraryHash) throw new Error('Library changed');
        preserve(dest);
      } else if (fs.existsSync(dest)) throw new Error('Library changed');
      move(stage, dest);
    }
    undo.push(...removeCreated);
    const sync = syncGlobalSkills(library, home, next, { onlyName: name, ensureOnly: true });
    if (sync.errors.length) throw new Error(sync.errors[0].message);
    for (const [ws, { rec, agents }] of projects) {
      undo.push(() => rec.exists ? writeRecord(ws, rec.record.enabled) : fs.rmSync(rec.path, { force: true }));
      const res = cmdEnable({ workspace: ws, library, names: [name], agents: agents.join(',') });
      if (!res.payload.ok) throw new Error(res.payload.errors[0].message);
    }
    writeLibraryMeta(library, next);
  } catch (err) {
    const errors = [err.message];
    for (const restore of undo.reverse()) {
      try { restore(); } catch (failure) { errors.push(failure.message); }
    }
    throw new Error(errors.join(' / '));
  }
  for (const item of trash) {
    writeTrashMetaBestEffort(library, item.id, {
      name,
      reason: item.libraryCopy ? 'replace' : 'import-local',
      meta: item.libraryCopy ? previous : next.skills[name],
    });
  }
  for (const dir of cleanup) {
    // What an open file keeps alive stays hidden; replaced mirrors are finished by sweepLeftovers.
    deleteHiddenFolder(dir);
  }
  return trash.map((item) => item.path);
}

function cmdLocal(ctx, command, args) {
  const { workspace, library, home } = ctx;
  const payload = { ok: true, command, workspace, library, results: [], errors: [] };
  const read = readLibraryMeta(library);
  if (!read.ok) return { exitCode: EXIT_CODES.FAILURE, payload: { ...payload, ok: false, errors: [read.error] } };
  const rows = command === 'clear-global' ? [] : discoverLocal(ctx, read.data);
  if (command === 'discover') payload.skills = rows;
  else if (!args.length) throw new Error('Missing selection');
  else for (const arg of args) {
    let name;
    try {
      const choice = JSON.parse(arg);
      name = choice.name;
      if (!isValidSkillName(name)) throw new Error('Invalid skill name');
      const current = readLibraryMeta(library);
      if (!current.ok) throw new Error(current.error.message);
      const meta = current.data;
      let trashed = [];
      if (command === 'clear-global') {
        const skill = meta.skills[name];
        if (!Array.isArray(skill?.globalTargets)) throw new Error('No imported global targets');
        const before = skill.globalTargets;
        skill.globalTargets = before.filter((id) => id !== choice.target && choice.target !== 'all');
        const sync = syncGlobalSkills(library, home, meta, { onlyName: name });
        try {
          if (sync.errors.length) throw new Error(sync.errors[0].message);
          writeLibraryMeta(library, meta);
        } catch (err) {
          skill.globalTargets = before;
          syncGlobalSkills(library, home, meta, { onlyName: name, ensureOnly: true });
          throw err;
        }
      } else {
        const row = rows.find((r) => r.name === name);
        if (!row || row.revision !== choice.revision) throw new Error('Local skills changed. Refresh and retry.');
        if (command === 'ignore-local') {
          meta.ignoredLocal ||= {};
          // A Bot's own copy is not ignored along with others of its name: it is never prompted
          // about, and stays available to import.
          const others = row.sources.filter((s) => !s.botOwn);
          for (const s of choice.undo || !others.length ? row.sources : others) {
            if (choice.undo) delete meta.ignoredLocal[s.path];
            else meta.ignoredLocal[s.path] = s.hash || localTree(s.path).hash;
          }
          writeLibraryMeta(library, meta);
        } else {
          trashed = adoptLocal(ctx, meta, row, choice.main ?? row.sources.findIndex((s) => !s.ignored && !s.blocked));
        }
      }
      payload.results.push({ name, ok: true, trashed });
    } catch (err) {
      payload.ok = false;
      payload.results.push({ name, ok: false });
      payload.errors.push(makeError('LOCAL_SKILL_ERROR', (name || '') + ': ' + err.message, { name }));
    }
  }
  return { exitCode: payload.ok ? EXIT_CODES.OK : EXIT_CODES.FAILURE, payload };
}

function cmdList({ workspace, library, home }) {
  const rec = readRecord(workspace);
  if (!rec.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'list',
        cliVersion: CLI_VERSION,
        workspace,
        library,
        targets: TARGETS,
        agents: AGENTS,
        installedAgents: installedAgents(),
        globalCategories: [],
        skills: [],
        missingFromLibrary: [],
        errors: [rec.error],
      },
    };
  }

  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'list',
        cliVersion: CLI_VERSION,
        workspace,
        library,
        targets: TARGETS,
        agents: AGENTS,
        installedAgents: installedAgents(),
        globalCategories: [],
        skills: [],
        missingFromLibrary: [],
        errors: [metaRes.error],
      },
    };
  }

  if (rec.exists) {
    // Nearly always registered already. Otherwise wait only briefly for the lock: showing the list
    // matters more, and the next list or enable registers the workspace anyway.
    let locked = false;
    try {
      if (registerWorkspace(library, workspace, { checkOnly: true }).needsWrite) {
        locked = acquireLibraryLock(library, 250);
        if (locked) registerWorkspace(library, workspace);
      }
    } catch {
      // best-effort registry update during list
    } finally {
      if (locked) releaseLibraryLock();
    }
  }

  const enabledMap = rec.record.enabled;
  const globalCategories = getGlobalCategoriesFromMeta(metaRes.data);
  const libSkills = readLibrarySkills(library);
  const sortedNames = Array.from(libSkills.keys()).sort(cmpAscii);

  const staleMirrorSet = new Set();

  const skills = sortedNames.map((name) => {
    const meta = libSkills.get(name);
    const agents = enabledMap[name] ? [...enabledMap[name]] : [];
    // Including the primary folder of an aliased one: a shared folder's entry is seen through it.
    const enabledDirs = dirsForAgentsIn(workspace, agents);
    const links = {};
    for (const target of TARGETS) {
      const info = inspectLink(workspace, library, target, name);
      links[target.dir] = serializeLinkInfo(info);
      if (enabledDirs.has(target.dir) && isStaleMirrorInfo(info)) {
        staleMirrorSet.add(name);
      }
    }
    // A second copy left by an older version is cleaned up by the same automatic resync.
    if (redundantCopies(workspace, library, name, agents).length > 0) staleMirrorSet.add(name);
    const globalLinks = {};
    const coverage = globalTargetsFor(metaRes.data, name);
    for (const gTarget of coverage.length ? coverage : GLOBAL_TARGETS) {
      const gInfo = inspectGlobalLink(home, library, gTarget, name);
      globalLinks[gTarget.key] = serializeLinkInfo(gInfo);
      if (coverage.length && isStaleMirrorInfo(gInfo)) {
        staleMirrorSet.add(name);
      }
    }
    // Expose recorded install source repo when present so the panel can tell same-source skills
    // apart from same-name skills from a different repository without inflating payload size.
    const rawSource = metaRes.data.skills[name]?.source;
    const source =
      rawSource && typeof rawSource.repo === 'string' && rawSource.repo
        ? { type: typeof rawSource.type === 'string' ? rawSource.type : 'github', repo: rawSource.repo }
        : undefined;
    return {
      name: meta.name,
      displayName: meta.displayName,
      description: meta.description,
      path: meta.path,
      tags: getSkillTagsFromMeta(metaRes.data, name),
      fileCount: countRegularFiles(meta.path),
      ...(source ? { source } : {}),
      enabled: agents.length > 0,
      agents,
      global: isSkillGlobal(metaRes.data, name),
      ...(isSkillGlobalOff(metaRes.data, name) ? { globalOff: true } : {}),
      globalTargets: coverage.map((t) => ({ id: t.id, agents: t.agents, explicit: metaRes.data.skills[name]?.globalTargets?.includes(t.id) === true })),
      links,
      globalLinks,
    };
  });

  // Also check other registered workspaces so the panel can auto-resync mirrors lagging elsewhere
  // (read-only registry scan, cheap stat/inode mirror checks).
  const reg = readWorkspaceRegistry(library, { pruneWrite: false });
  if (reg.ok) {
    for (const ws of reg.workspaces) {
      if (pathsEqual(ws, workspace)) continue;
      const otherRec = readRecord(ws);
      if (!otherRec.ok) continue;
      for (const [name, wsAgents] of Object.entries(otherRec.record.enabled)) {
        if (!libSkills.has(name) || staleMirrorSet.has(name)) continue;
        if (redundantCopies(ws, library, name, wsAgents).length > 0) staleMirrorSet.add(name);
        for (const dir of dirsForAgentsIn(ws, wsAgents)) {
          const target = getTargetByDir(dir);
          if (!target || effectiveTargetMode(ws, dir, target.mode) !== 'mirror') continue;
          const info = inspectLink(ws, library, target, name);
          if (isStaleMirrorInfo(info)) {
            staleMirrorSet.add(name);
            break;
          }
        }
      }
    }
  }

  const staleMirrors = Array.from(staleMirrorSet).sort(cmpAscii);

  const missingFromLibrary = Object.keys(enabledMap)
    .filter((name) => !libSkills.has(name))
    .sort(cmpAscii)
    .map((name) => {
      const links = {};
      for (const target of TARGETS) {
        links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, name));
      }
      return {
        name,
        enabled: true,
        agents: [...enabledMap[name]],
        links,
      };
    });

  return {
    exitCode: EXIT_CODES.OK,
    payload: {
      ok: true,
      command: 'list',
      cliVersion: CLI_VERSION,
      workspace,
      library,
      targets: TARGETS,
      agents: AGENTS,
      installedAgents: installedAgents(),
      globalCategories,
      // Lets the panel show its turn-off button only for a CLI that knows `global skill`.
      canGlobalOff: true,
      // Likewise for the one-click button: `--modified restore` (enable, global resolve).
      canRestore: true,
      record: {
        path: rec.path,
        exists: rec.exists,
        version: rec.record.version,
        enabled: rec.record.enabled,
      },
      skills,
      missingFromLibrary,
      staleMirrors,
      canDiscover: true,
      trashCount: countTrashEntries(library),
      errors: [],
    },
  };
}

function chooseExitCode(errors) {
  if (errors.length === 0) return EXIT_CODES.OK;
  const codes = new Set(errors.map((e) => e.code));
  for (const c of codes) {
    if (
      c === 'RECORD_READ_ERROR' ||
      c === 'INVALID_RECORD' ||
      c === 'INVALID_META' ||
      c === 'INVALID_REGISTRY' ||
      c === 'REMOVE_BLOCKED' ||
      c === 'LOCK_TIMEOUT' ||
      c === 'IO_ERROR' ||
      c === 'FILE_IN_USE' ||
      c === 'GIT_EXCLUDE_ERROR' ||
      c === 'WORKSPACE_ACCESS_ERROR'
    ) {
      return EXIT_CODES.FAILURE;
    }
  }
  if (codes.has('SKILL_NOT_FOUND') || codes.has('SOURCE_NOT_FOUND') || codes.has('WORKSPACE_NOT_FOUND')) {
    return EXIT_CODES.NOT_FOUND;
  }
  if (
    codes.has('INVALID_NAME') ||
    codes.has('INVALID_TAG') ||
    codes.has('USAGE_ERROR') ||
    codes.has('UNKNOWN_FLAG') ||
    codes.has('CONFLICTING_FLAGS')
  ) {
    return EXIT_CODES.USAGE;
  }
  if (codes.has('LINK_CONFLICT') || codes.has('MIRROR_MODIFIED') || codes.has('SKILL_IS_GLOBAL')) {
    return EXIT_CODES.PARTIAL;
  }
  return EXIT_CODES.FAILURE;
}

function cmdEnable({ workspace, library, names, agents: requestedAgentsInput, modified }) {
  if (names.length === 0) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'enable',
        workspace,
        library,
        targets: TARGETS,
        results: [],
        errors: [makeError('USAGE_ERROR', 'enable requires at least one skill name')],
      },
    };
  }

  let requestedAgents;
  if (requestedAgentsInput !== undefined) {
    const parsedAgents = parseAgentsFlag(requestedAgentsInput);
    if (!parsedAgents.ok) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'enable',
          workspace,
          library,
          targets: TARGETS,
          results: [],
          errors: [parsedAgents.error],
        },
      };
    }
    requestedAgents = parsedAgents.agents;
  } else {
    requestedAgents = [...ALL_AGENT_IDS];
  }

  // If a requested folder is an alias of another target folder, the entry has to be created in the
  // primary folder (the alias then shows it too); see findTargetDirAlias.
  const desiredDirsFor = (agents) => dirsForAgentsIn(workspace, agents);

  const rec = readRecord(workspace);
  if (!rec.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'enable',
        workspace,
        library,
        targets: TARGETS,
        results: [],
        errors: [rec.error],
      },
    };
  }

  if (modified === 'restore') return restoreEdited({ workspace, library, names, rec });

  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'enable',
        workspace,
        library,
        targets: TARGETS,
        results: [],
        errors: [metaRes.error],
      },
    };
  }

  const enabledMap = cloneEnabledMap(rec.record.enabled);
  const errors = [];
  const results = [];
  const seen = new Set();
  let mutatedRecord = false;
  // What puts the disk back, per skill, should the record not be writable.
  const undo = new Map();

  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);

    const prevAgents = enabledMap[name] ? [...enabledMap[name]] : [];
    // The folders the record had in use before this command (the primary folder of an alias too).
    const prevDirs = dirsForAgentsIn(workspace, prevAgents);

    if (!isValidSkillName(name)) {
      const err = makeError(
        'INVALID_NAME',
        `Invalid skill name "${name}": must match ${SKILL_NAME_RE} without path separators or "..", and must not be a reserved name (Object.prototype keys such as toString, Windows device names such as CON, or a trailing ".")`,
        { name }
      );
      errors.push(err);
      results.push({ name, ok: false, enabled: prevAgents.length > 0, agents: prevAgents, links: {} });
      continue;
    }

    if (!hasValidSkillInLibrary(library, name)) {
      const expectedDir = getExpectedSkillDir(library, name);
      const err = makeError(
        'SKILL_NOT_FOUND',
        `Skill "${name}" not found in library (expected ${path.join(expectedDir, SKILL_FILENAME)})`,
        { name, path: expectedDir }
      );
      errors.push(err);
      results.push({ name, ok: false, enabled: prevAgents.length > 0, agents: prevAgents, links: {} });
      continue;
    }

    if (isSkillGlobal(metaRes.data, name)) {
      const err = makeError(
        'SKILL_IS_GLOBAL',
        `Skill "${name}" belongs to a global category and is managed globally; cannot enable per-workspace`,
        { name }
      );
      errors.push(err);
      results.push({ name, ok: false, enabled: prevAgents.length > 0, agents: prevAgents, links: {} });
      continue;
    }

    const expectedTarget = canonicalPath(getExpectedSkillDir(library, name));
    const links = {};
    const undoSteps = [];
    undo.set(name, { agents: prevAgents, steps: undoSteps });
    let skillHadError = false;
    let removalFailed = false;
    // Folders where writing this skill failed: what is not on disk there is not recorded as on.
    const writeFailed = new Set();

    // Pre-inspect existing targets before mutating any of them. Targets that were initially missing are re-inspected in-loop in case an alias folder becomes live.
    const preInspected = new Map(TARGETS.map((t) => [t.dir, inspectLink(workspace, library, t, name)]));

    // A folder the new agent set no longer needs may hold a copy the user edited. Without a
    // decision about it, only add: agents that were on stay on, so the record never claims "off"
    // for a folder that still has files in it.
    let agents = requestedAgents;
    let desiredDirs = desiredDirsFor(agents);
    const undecided = new Set();
    if (!modified) {
      for (const target of TARGETS) {
        const info = preInspected.get(target.dir);
        // An alias folder shows its primary folder's edited copy; that one is decided on its own.
        // (A second copy that is not wanted any more is left alone: its agent stays on.)
        if (info.userModified && !info.alias && !desiredDirs.has(target.dir) &&
            !redundantDirsFor(workspace, agents).includes(target.dir)) {
          undecided.add(target.dir);
          skillHadError = true;
          errors.push(mirrorModifiedError(name, info.path));
        }
      }
      if (undecided.size > 0) {
        agents = normalizeAgents([...prevAgents, ...requestedAgents]);
        desiredDirs = desiredDirsFor(agents);
      }
    }

    // Alias folders are reported once everything else is done: they show what their primary folder
    // holds afterwards, not what it held before this command changed it.
    const aliasTargets = [];
    for (const target of TARGETS) {
      const targetDirAbs = path.join(workspace, target.dir);
      const cachedInfo = preInspected.get(target.dir);
      const info = cachedInfo && cachedInfo.status !== 'missing' ? cachedInfo : inspectLink(workspace, library, target, name);

      // Aliased folder: everything happens in its primary folder (findTargetDirAlias).
      if (info.alias) {
        aliasTargets.push(target);
        continue;
      }

      if (undecided.has(target.dir)) {
        links[target.dir] = serializeLinkInfo(info, 'skipped_conflict');
        continue;
      }

      // The mode this folder really uses: a folder shared with a mirror folder holds mirrors
      // (effectiveTargetMode), whatever the table says for the target.
      const mode = info.mode;

      if (desiredDirs.has(target.dir)) {
        if (info.status === 'linked') {
          links[target.dir] = serializeLinkInfo(info, 'unchanged');
          continue;
        }

        if (info.status === 'missing') {
          try {
            if (mode === 'mirror') {
              const created = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
              undoSteps.push(() => removeManagedEntry(info.path, { isMirror: true }));
              links[target.dir] = serializeLinkInfo(created, 'created');
            } else {
              fs.mkdirSync(targetDirAbs, { recursive: true });
              fs.symlinkSync(expectedTarget, info.path, 'dir');
              undoSteps.push(() => removeManagedEntry(info.path, { isMirror: false }));
              links[target.dir] = serializeLinkInfo(
                { status: 'linked', owned: true, mode: 'symlink', path: info.path, target: expectedTarget },
                'created'
              );
            }
          } catch (err) {
            skillHadError = true;
            writeFailed.add(target.dir);
            const isConflict = err && (err.code === 'EEXIST' || err.code === 'ENOTDIR');
            const code = isConflict ? 'LINK_CONFLICT' : 'IO_ERROR';
            errors.push(
              makeError(code, `Failed to link ${name} at ${info.path}: ${err.message}`, {
                name,
                path: info.path,
              })
            );
            links[target.dir] = serializeLinkInfo(
              { status: 'conflict', owned: false, mode, path: info.path, detail: err.message },
              'conflict'
            );
          }
          continue;
        }

        // Mirror re-sync / legacy symlink migration when owned & broken (never if userModified/conflict)
        if (mode === 'mirror' && info.status === 'broken' && info.owned && !info.userModified) {
          try {
            const synced = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
            links[target.dir] = serializeLinkInfo(synced, 'created');
          } catch (err) {
            skillHadError = true;
            writeFailed.add(target.dir);
            errors.push(
              ioError(`Failed to sync mirror for ${name} at ${info.path}`, err, {
                name,
                path: info.path,
              })
            );
            links[target.dir] = serializeLinkInfo(info, 'error');
          }
          continue;
        }

        // Conflict (real file/dir, user-modified mirror, or foreign symlink): NEVER touch
        skillHadError = true;
        errors.push(
          makeError(
            'LINK_CONFLICT',
            `Conflict at ${info.path} (${info.detail || info.status}); left untouched`,
            { name, path: info.path }
          )
        );
        links[target.dir] = serializeLinkInfo(info, 'conflict');
      } else {
        // Target dir is NOT desired for this agent set: remove OUR own link/mirror if present
        if (info.status === 'missing') {
          links[target.dir] = serializeLinkInfo(info, 'absent');
          continue;
        }

        // A symlink into the library in a folder shared with another target, which the record did
        // not say was in use for this skill, may be the user's own: only a recorded one is cleaned.
        if (info.legacySymlink && info.sharedFolder && !prevDirs.has(target.dir)) {
          links[target.dir] = serializeLinkInfo(info, 'unchanged');
          continue;
        }

        // A second copy goes only once the folder the agent reads has the skill.
        if (redundantDirsFor(workspace, agents).includes(target.dir) &&
            inspectLink(workspace, library, '.agents/skills', name).status !== 'linked') {
          links[target.dir] = serializeLinkInfo(info, 'unchanged');
          continue;
        }

        if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
          try {
            removeManagedEntry(info.path, {
              isMirror: mode === 'mirror',
              legacySymlink: Boolean(info.legacySymlink),
            });
            undoSteps.push(() => restoreEntry(info, targetDirAbs, name, expectedTarget));
            links[target.dir] = serializeLinkInfo(
              { status: 'missing', owned: false, mode, path: info.path },
              'removed'
            );
          } catch (err) {
            skillHadError = true;
            removalFailed = true;
            errors.push(
              ioError(`Failed to remove managed entry ${info.path}`, err, {
                name,
                path: info.path,
              })
            );
            links[target.dir] = serializeLinkInfo(info, 'error');
          }
          continue;
        }

        if (info.userModified && redundantDirsFor(workspace, agents).includes(target.dir)) {
          links[target.dir] = serializeLinkInfo(info, 'unchanged');
          continue;
        }

        if (info.userModified) {
          const settled = settleInWorkspace({ workspace, library, name, target, info, modified });
          links[target.dir] = settled.link;
          if (settled.error) {
            skillHadError = true;
            removalFailed = true;
            errors.push(settled.error);
          }
          continue;
        }

        // Unmanaged foreign entry in a non-desired target dir: leave untouched without error
        links[target.dir] = serializeLinkInfo(info, 'unchanged');
      }
    }

    for (const target of aliasTargets) {
      links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, name), 'shared');
    }

    // The record says what is on disk: an agent whose folder could not be written stays off, and one
    // whose folder could not be cleared (a file in it is open) stays on. (A stranger's folder of the
    // same name is different: the agent stays chosen and the card reports the conflict.)
    if (writeFailed.size > 0) agents = dropFailedAgents(workspace, library, name, agents, writeFailed);
    if (removalFailed) agents = normalizeAgents([...agents, ...agentsStillLinked(workspace, library, name, prevAgents)]);
    if (agents.length > 0) enabledMap[name] = [...agents];
    else delete enabledMap[name];
    mutatedRecord = true;
    results.push({ name, ok: !skillHadError, enabled: agents.length > 0, agents: [...agents], links });
  }

  // Until the write succeeds, the record is what it was.
  let savedRecord = oldRecord(rec);
  let gitExclude = { updated: false, path: null, entries: [] };

  if (mutatedRecord) {
    try {
      if (recordChanged(rec, enabledMap)) savedRecord = writeRecord(workspace, enabledMap);
    } catch (err) {
      errors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
      rollBack({ workspace, library, results, undo, record: rec.record.enabled, errors });
    }
    try {
      registerWorkspace(library, workspace);
    } catch {
      // best-effort registry update
    }
    try {
      gitExclude = updateGitExclude(workspace, library);
    } catch (err) {
      errors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude: ${err.message}`));
    }
  }

  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'enable',
      workspace,
      library,
      targets: TARGETS,
      results,
      record: savedRecord,
      gitExclude,
      errors,
    },
  };
}

/**
 * `enable --modified restore`: put the library version back over the edited copies of skills that are
 * on here. The record, unedited folders and edited copies left where an agent is off stay as they are.
 */
function restoreEdited({ workspace, library, names, rec }) {
  const enabledMap = cloneEnabledMap(rec.record.enabled);
  const errors = [];
  const results = [];
  const settled = [];

  for (const name of new Set(names)) {
    if (!isValidSkillName(name) || !hasValidSkillInLibrary(library, name)) {
      errors.push(makeError('SKILL_NOT_FOUND', `Skill "${name}" not found in library`, { name }));
      results.push({ name, ok: false, enabled: false, agents: [], links: {} });
      continue;
    }
    const agents = enabledMap[name] || [];
    const before = errors.length;
    const used = dirsForAgentsIn(workspace, agents);
    // A second copy in a shared folder setup (redundantDirsFor) is only moved away: the folder its
    // agent reads already has the skill.
    for (const dir of [...used, ...redundantDirsFor(workspace, agents)]) {
      const info = inspectLink(workspace, library, dir, name);
      if (info.alias || !info.userModified) continue;
      const from = { workspace, target: dir };
      try {
        if (used.has(dir)) settled.push(restoreModifiedMirror(library, name, info.path, from));
        else if (inspectLink(workspace, library, '.agents/skills', name).status === 'linked') {
          settled.push(settleModifiedMirror(library, name, info.path, 'trash', from));
        }
      } catch (err) {
        if (err.settled) settled.push(err.settled);
        errors.push(ioError(`Failed to restore ${info.path}`, err, { name, path: info.path }));
      }
    }
    const links = {};
    for (const target of TARGETS) {
      links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, name));
    }
    results.push({ name, ok: errors.length === before, enabled: agents.length > 0, agents: [...agents], links });
  }

  let gitExclude = { updated: false, path: null, entries: [] };
  try {
    gitExclude = updateGitExclude(workspace, library);
  } catch (err) {
    errors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude: ${err.message}`));
  }

  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'enable',
      workspace,
      library,
      targets: TARGETS,
      results,
      settled,
      record: oldRecord(rec),
      gitExclude,
      errors,
    },
  };
}

function dropFailedAgents(workspace, library, name, agents, writeFailed) {
  // Antigravity reads through .agents/skills unless it has its own folder in this set.
  const ownFolder = dirsForAgentsIn(workspace, agents).has('.agent/skills');
  return normalizeAgents(agents.filter((id) => {
    const reads = id === 'antigravity' && !ownFolder ? 'codex' : id;
    return ![...dirsForAgentsIn(workspace, [reads])].some((dir) => writeFailed.has(dir)) ||
      agentHasSkill(workspace, library, name, id);
  }));
}

function oldRecord(rec) {
  return {
    path: rec.path,
    exists: rec.exists,
    version: rec.record.version,
    enabled: normalizeEnabledMap(rec.record.enabled),
  };
}

function recordChanged(rec, enabledMap) {
  return rec.diskVersion === 1 ||
    JSON.stringify(normalizeEnabledMap(enabledMap)) !== JSON.stringify(normalizeEnabledMap(rec.record.enabled));
}

/** Make an entry that was just removed again (from the library, so as new as it gets). */
function restoreEntry(info, targetDirAbs, name, expectedTarget) {
  if (info.mode === 'mirror') buildAndInstallMirror(targetDirAbs, name, expectedTarget);
  else fs.symlinkSync(expectedTarget, info.path, 'dir');
}

/**
 * The record could not be written: put back what this command changed for the skills whose state the
 * record was to change, and report them as they were. An edited copy that was already moved to the
 * recycle bin or handed to the project (--modified) stays there.
 */
function rollBack({ workspace, library, results, undo, record, errors }) {
  for (const result of results) {
    const entry = undo.get(result.name);
    if (!entry) continue;
    const before = normalizeAgents(record[result.name] || []);
    for (const step of [...entry.steps].reverse()) {
      try {
        step();
      } catch (err) {
        errors.push(ioError(`Failed to undo a change to ${result.name}`, err, { name: result.name }));
      }
    }
    result.ok = false;
    result.enabled = before.length > 0;
    result.agents = before;
    for (const target of TARGETS) {
      if (result.links[target.dir]) {
        result.links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, result.name));
      }
    }
  }
}

/** Apply --modified to one edited project copy; returns the link entry and an error, if any. */
function settleInWorkspace({ workspace, library, name, target, info, modified }) {
  try {
    const { action } = settleModifiedMirror(library, name, info.path, modified, { workspace, target: target.dir });
    return { link: serializeLinkInfo(inspectLink(workspace, library, target, name), action) };
  } catch (err) {
    return {
      link: serializeLinkInfo(info, 'error'),
      error: ioError(`Failed to ${modified} the edited copy at ${info.path}`, err, {
        name,
        path: info.path,
      }),
    };
  }
}

function cmdDisable({ workspace, library, names, modified }) {
  if (names.length === 0) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'disable',
        workspace,
        library,
        targets: TARGETS,
        results: [],
        errors: [makeError('USAGE_ERROR', 'disable requires at least one skill name')],
      },
    };
  }

  const rec = readRecord(workspace);
  if (!rec.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'disable',
        workspace,
        library,
        targets: TARGETS,
        results: [],
        errors: [rec.error],
      },
    };
  }

  const enabledMap = cloneEnabledMap(rec.record.enabled);
  const initialCount = Object.keys(enabledMap).length;
  const errors = [];
  const results = [];
  const seen = new Set();
  const undo = new Map();
  let processedAnyValid = false;

  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);

    const prevAgents = enabledMap[name] ? [...enabledMap[name]] : [];

    if (!isValidSkillName(name)) {
      errors.push(
        makeError(
          'INVALID_NAME',
          `Invalid skill name "${name}": must match ${SKILL_NAME_RE} without path separators or "..", and must not be a reserved name (Object.prototype keys such as toString, Windows device names such as CON, or a trailing ".")`,
          { name }
        )
      );
      results.push({ name, ok: false, wasEnabled: prevAgents.length > 0, enabled: prevAgents.length > 0, agents: prevAgents, links: {} });
      continue;
    }

    processedAnyValid = true;
    const wasEnabled = prevAgents.length > 0;
    const links = {};
    let skillHadError = false;

    // Pre-inspect all target folders before removing anything.
    const preInspected = new Map(TARGETS.map((t) => [t.dir, inspectLink(workspace, library, t, name)]));

    // All or nothing: with an edited copy and no decision about it, switching off the other
    // folders and clearing the record used to leave a half-disabled skill that looked "off".
    // (An alias folder shows its primary folder's edited copy; that one counts once, as itself.)
    const edited = TARGETS.filter((t) => preInspected.get(t.dir).userModified && !preInspected.get(t.dir).alias);
    if (edited.length > 0 && !modified) {
      for (const target of TARGETS) {
        const info = preInspected.get(target.dir);
        const action = info.alias ? 'shared' : info.userModified ? 'skipped_conflict' : info.status === 'missing' ? 'absent' : 'unchanged';
        links[target.dir] = serializeLinkInfo(info, action);
      }
      for (const target of edited) errors.push(mirrorModifiedError(name, preInspected.get(target.dir).path));
      results.push({ name, ok: false, wasEnabled, enabled: wasEnabled, agents: prevAgents, links });
      continue;
    }
    const undoSteps = [];
    undo.set(name, { agents: prevAgents, steps: undoSteps });
    // An entry of ours that could not be removed is still in use: keep it recorded so the panel shows
    // it as on and the user can retry.
    let ownEntryLeft = false;
    // Reported at the end, as what the primary folder holds after this command.
    const aliasTargets = [];

    for (const target of TARGETS) {
      const info = preInspected.get(target.dir);

      // Aliased folder: its entry is removed through the primary folder (findTargetDirAlias).
      if (info.alias) {
        aliasTargets.push(target);
        continue;
      }

      if (info.status === 'missing') {
        links[target.dir] = serializeLinkInfo(info, 'absent');
        continue;
      }

      // ONLY remove if it is OUR managed symlink or OUR unmodified mirror directory
      if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
        try {
          removeManagedEntry(info.path, {
            isMirror: info.mode === 'mirror',
            legacySymlink: Boolean(info.legacySymlink),
          });
          const dirAbs = path.join(workspace, target.dir);
          undoSteps.push(() => restoreEntry(info, dirAbs, name, canonicalPath(getExpectedSkillDir(library, name))));
          links[target.dir] = serializeLinkInfo(
            { status: 'missing', owned: false, mode: info.mode, path: info.path },
            'removed'
          );
        } catch (err) {
          skillHadError = true;
          ownEntryLeft = true;
          errors.push(
            ioError(`Failed to remove managed entry ${info.path}`, err, {
              name,
              path: info.path,
            })
          );
          links[target.dir] = serializeLinkInfo(info, 'error');
        }
        continue;
      }

      if (info.userModified) {
        const settled = settleInWorkspace({ workspace, library, name, target, info, modified });
        links[target.dir] = settled.link;
        if (settled.error) {
          skillHadError = true;
          ownEntryLeft = true;
          errors.push(settled.error);
        }
        continue;
      }

      // Real file/dir or foreign symlink: NEVER touch, report it
      skillHadError = true;
      errors.push(
        makeError(
          'LINK_CONFLICT',
          `Left non-managed entry untouched at ${info.path} (${info.detail || info.status})`,
          { name, path: info.path }
        )
      );
      links[target.dir] = serializeLinkInfo(info, 'skipped_conflict');
    }

    for (const target of aliasTargets) {
      links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, name), 'shared');
    }

    if (ownEntryLeft && wasEnabled) {
      // The other folders are cleared already, so record only the agents that still have the skill.
      const left = agentsStillLinked(workspace, library, name, prevAgents);
      const agents = left.length > 0 ? left : prevAgents;
      enabledMap[name] = [...agents];
      results.push({ name, ok: false, wasEnabled, enabled: true, agents, links });
      continue;
    }
    delete enabledMap[name];
    results.push({ name, ok: !skillHadError, wasEnabled, enabled: false, agents: [], links });
  }

  let savedRecord = oldRecord(rec);
  let gitExclude = { updated: false, path: null, entries: [] };

  if (processedAnyValid) {
    if (rec.exists || initialCount !== Object.keys(enabledMap).length) {
      try {
        if (recordChanged(rec, enabledMap)) savedRecord = writeRecord(workspace, enabledMap);
      } catch (err) {
        errors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
        rollBack({ workspace, library, results, undo, record: rec.record.enabled, errors });
      }
      try {
        registerWorkspace(library, workspace);
      } catch {
        // best-effort registry update
      }
    }
    try {
      gitExclude = updateGitExclude(workspace, library);
    } catch (err) {
      errors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude: ${err.message}`));
    }
  }

  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'disable',
      workspace,
      library,
      targets: TARGETS,
      results,
      record: savedRecord,
      gitExclude,
      errors,
    },
  };
}

// ---------------------------------------------------------------------------
// Import command (safe recursive scan + copy with limits and symlink guard)
// ---------------------------------------------------------------------------

export function isPathInside(rootReal, candidateReal, platform = process.platform) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const rootNorm = normalizePathForCompare(rootReal, platform);
  const candNorm = normalizePathForCompare(candidateReal, platform);
  if (candNorm === rootNorm) return true;
  const prefix = rootNorm.endsWith(pathMod.sep) ? rootNorm : rootNorm + pathMod.sep;
  return candNorm.startsWith(prefix);
}

/**
 * Walk sourceDir without following symlinks outside sourceDir.
 * Collects a flat plan of entries to create and validates counts, byte size,
 * and symlink containment before touching destination.
 */
function scanImportSource(sourceReal) {
  const entries = []; // { relPath, type: 'dir' | 'file' | 'symlink', mode, srcPath, linkTarget? }
  let fileCount = 0;
  let totalBytes = 0;

  function walk(curDir, relPrefix) {
    const dirents = fs.readdirSync(curDir, { withFileTypes: true });
    // Deterministic ordering
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      // Neither copied nor counted: a clone's history can be larger than the skill itself.
      if (isGitMetadataEntry(d.name)) continue;
      const srcPath = path.join(curDir, d.name);
      const relPath = relPrefix ? path.join(relPrefix, d.name) : d.name;
      const lst = fs.lstatSync(srcPath);

      if (lst.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(srcPath);
        const lexicalTarget = path.resolve(path.dirname(srcPath), rawTarget);
        const canonicalTarget = canonicalPath(lexicalTarget);

        // First verify lexical/canonical resolution does not leave sourceReal
        if (!isPathInside(sourceReal, canonicalTarget)) {
          return {
            ok: false,
            error: makeError(
              'SYMLINK_ESCAPE',
              `Refusing import: symlink "${relPath}" points outside source directory (${rawTarget})`,
              { path: srcPath }
            ),
          };
        }

        // If target exists, verify its realpath also stays inside sourceReal
        try {
          const realTarget = fs.realpathSync(srcPath);
          if (!isPathInside(sourceReal, realTarget)) {
            return {
              ok: false,
              error: makeError(
                'SYMLINK_ESCAPE',
                `Refusing import: symlink "${relPath}" resolves outside source directory (${rawTarget})`,
                { path: srcPath }
              ),
            };
          }
          // Re-express as relative symlink inside the copied tree
          const relTarget = path.relative(path.dirname(srcPath), realTarget);
          fileCount++;
          if (fileCount > IMPORT_MAX_FILES) {
            return {
              ok: false,
              error: makeError(
                'IMPORT_TOO_MANY_FILES',
                `Refusing import: exceeds maximum of ${IMPORT_MAX_FILES} files`,
                { path: sourceReal }
              ),
            };
          }
          entries.push({ relPath, type: 'symlink', srcPath, linkTarget: relTarget });
        } catch {
          // Dangling symlink pointing inside sourceReal: still reject broken symlinks or preserve?
          // Preserve relative target if inside sourceReal, without following it.
          const relTarget = path.relative(path.dirname(srcPath), canonicalTarget);
          fileCount++;
          if (fileCount > IMPORT_MAX_FILES) {
            return {
              ok: false,
              error: makeError(
                'IMPORT_TOO_MANY_FILES',
                `Refusing import: exceeds maximum of ${IMPORT_MAX_FILES} files`,
                { path: sourceReal }
              ),
            };
          }
          entries.push({ relPath, type: 'symlink', srcPath, linkTarget: relTarget });
        }
        continue;
      }

      if (lst.isDirectory()) {
        entries.push({ relPath, type: 'dir', mode: lst.mode & 0o777, srcPath });
        const sub = walk(srcPath, relPath);
        if (!sub.ok) return sub;
        continue;
      }

      if (lst.isFile()) {
        fileCount++;
        if (fileCount > IMPORT_MAX_FILES) {
          return {
            ok: false,
            error: makeError(
              'IMPORT_TOO_MANY_FILES',
              `Refusing import: exceeds maximum of ${IMPORT_MAX_FILES} files`,
              { path: sourceReal }
            ),
          };
        }
        totalBytes += lst.size;
        if (totalBytes > IMPORT_MAX_BYTES) {
          return {
            ok: false,
            error: makeError(
              'IMPORT_TOO_LARGE',
              `Refusing import: exceeds maximum size of ${IMPORT_MAX_BYTES} bytes (50 MiB)`,
              { path: sourceReal }
            ),
          };
        }
        entries.push({ relPath, type: 'file', mode: lst.mode & 0o777, srcPath });
        continue;
      }

      return {
        ok: false,
        error: makeError(
          'UNSUPPORTED_FILE_TYPE',
          `Refusing import: unsupported file type at "${relPath}"`,
          { path: srcPath }
        ),
      };
    }
    return { ok: true };
  }

  const walkRes = walk(sourceReal, '');
  if (!walkRes.ok) return walkRes;
  return { ok: true, entries, fileCount, totalBytes };
}

function cmdImport({ workspace, library, home, sourcePath, explicitName, replace }) {
  if (!sourcePath) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        errors: [makeError('USAGE_ERROR', 'import requires a source folder path')],
      },
    };
  }

  const resolvedArg = path.resolve(expandHome(sourcePath));
  let srcStat;
  try {
    srcStat = fs.statSync(resolvedArg);
  } catch (err) {
    const code = err && err.code === 'ENOENT' ? 'SOURCE_NOT_FOUND' : 'IO_ERROR';
    const exitCode = code === 'SOURCE_NOT_FOUND' ? EXIT_CODES.NOT_FOUND : EXIT_CODES.FAILURE;
    return {
      exitCode,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        source: resolvedArg,
        errors: [makeError(code, `Source path not found or inaccessible: ${resolvedArg}`, { path: resolvedArg })],
      },
    };
  }

  if (!srcStat.isDirectory()) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        source: resolvedArg,
        errors: [makeError('INVALID_SOURCE', `Source path is not a directory: ${resolvedArg}`, { path: resolvedArg })],
      },
    };
  }

  const sourceReal = fs.realpathSync(resolvedArg);
  const skillName = explicitName !== undefined ? explicitName : path.basename(sourceReal);

  if (!isValidSkillName(skillName)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        errors: [
          makeError(
            'INVALID_NAME',
            `Invalid skill name "${skillName}": must match ${SKILL_NAME_RE} without path separators or "..", and must not be a reserved name (Object.prototype keys such as toString, Windows device names such as CON, or a trailing ".")`,
            { name: skillName }
          ),
        ],
      },
    };
  }

  // Scan first (catches escaping SKILL.md symlink as well as limits)
  const scan = scanImportSource(sourceReal);
  if (!scan.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        errors: [scan.error],
      },
    };
  }

  // Verify SKILL.md exists as a file inside sourceReal
  const skillMdPath = path.join(sourceReal, SKILL_FILENAME);
  let hasSkillMd = false;
  try {
    hasSkillMd = fs.statSync(skillMdPath).isFile();
  } catch {
    hasSkillMd = false;
  }
  if (!hasSkillMd) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        errors: [
          makeError('MISSING_SKILL_MD', `Source folder must contain ${SKILL_FILENAME}: ${sourceReal}`, {
            name: skillName,
            path: skillMdPath,
          }),
        ],
      },
    };
  }

  const libSkillsDir = getLibrarySkillsDir(library);
  const destDir = path.join(libSkillsDir, skillName);

  // Refuse importing a skill onto itself
  if (fs.existsSync(destDir) && canonicalPath(destDir) === sourceReal) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        destination: destDir,
        errors: [
          makeError('IMPORT_SAME_PATH', `Source and destination are the same directory: ${destDir}`, {
            name: skillName,
            path: destDir,
          }),
        ],
      },
    };
  }

  const destExists = (() => {
    try {
      fs.lstatSync(destDir);
      return true;
    } catch {
      return false;
    }
  })();

  if (destExists && !replace) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        destination: destDir,
        errors: [
          makeError(
            'SKILL_ALREADY_EXISTS',
            `Skill "${skillName}" already exists in library at ${destDir}; pass --replace to overwrite`,
            { name: skillName, path: destDir }
          ),
        ],
      },
    };
  }

  fs.mkdirSync(libSkillsDir, { recursive: true });
  const stagingDir = path.join(libSkillsDir, `.staging-${skillName}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);

  let trashedPath = null;
  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    for (const entry of scan.entries) {
      const outPath = path.join(stagingDir, entry.relPath);
      if (entry.type === 'dir') {
        fs.mkdirSync(outPath, { recursive: true, mode: entry.mode });
      } else if (entry.type === 'file') {
        fs.copyFileSync(entry.srcPath, outPath);
        try {
          fs.chmodSync(outPath, entry.mode);
        } catch {
          // ignore chmod failures on filesystems that do not support it
        }
      } else if (entry.type === 'symlink') {
        try {
          fs.symlinkSync(entry.linkTarget, outPath);
        } catch (symErr) {
          if (!IS_WINDOWS || !symErr || (symErr.code !== 'EPERM' && symErr.code !== 'EACCES')) {
            throw symErr;
          }
          const resolvedSrc = path.resolve(path.dirname(entry.srcPath), entry.linkTarget);
          const targetStat = fs.statSync(resolvedSrc);
          if (targetStat.isDirectory()) {
            fs.symlinkSync(resolvedSrc, outPath, 'junction');
          } else {
            fs.copyFileSync(resolvedSrc, outPath);
          }
        }
      }
    }

    let trashedId = null;
    if (destExists) {
      const ts = formatTimestamp();
      const alloc = allocateTrashPath(library, skillName, ts);
      const existingMetaRes = readLibraryMeta(library);
      const prevSkillMeta =
        existingMetaRes.ok &&
        existingMetaRes.data.skills &&
        Object.prototype.hasOwnProperty.call(existingMetaRes.data.skills, skillName)
          ? existingMetaRes.data.skills[skillName]
          : null;
      renameDirSync(destDir, alloc.path);
      trashedPath = alloc.path;
      trashedId = alloc.id;
      writeTrashMetaBestEffort(library, trashedId, {
        name: skillName,
        trashedAt: new Date().toISOString(),
        reason: 'replace',
        meta: prevSkillMeta,
      });
    }

    try {
      renameDirSync(stagingDir, destDir);
    } catch (renameErr) {
      // Roll back trash move if final rename fails
      if (trashedPath && !fs.existsSync(destDir)) {
        try {
          renameDirSync(trashedPath, destDir);
          if (trashedId) removeTrashMetaBestEffort(library, trashedId);
        } catch {
          // ignore rollback error
        }
      }
      throw renameErr;
    }
  } catch (err) {
    rmDirBestEffort(stagingDir);
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        destination: destDir,
        errors: [ioError(`Failed to import skill "${skillName}"`, err, { name: skillName, path: destDir })],
      },
    };
  }

  // (v1.0.0 review A#10) Replacing the library folder changes its inode; rebuild mirrors in every
  // workspace where the skill is enabled instead of leaving them on the old copy.
  const errors = destExists ? resyncReplacedSkill(library, home, skillName) : [];
  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'import',
      workspace,
      library,
      name: skillName,
      source: sourceReal,
      destination: canonicalPath(destDir),
      replaced: destExists,
      trashedPath,
      fileCount: scan.fileCount,
      totalBytes: scan.totalBytes,
      errors,
    },
  };
}

// ---------------------------------------------------------------------------
// Install from GitHub
// ---------------------------------------------------------------------------
//
// Two steps, so the panel can show what a repository holds before anything is installed:
//   install <github-url>                 download into <lib>/.downloads/<token>/ and list the skills found
//   install --from <token> [--replace] -- <name...>   import the chosen ones into the library
// A download is kept for DOWNLOAD_TTL_MS; every install call prunes older ones.

export const DOWNLOADS_DIRNAME = '.downloads';
export const DOWNLOAD_TTL_MS = 60 * 60 * 1000;
const GIT_TIMEOUT_MS = 120 * 1000;
const INSTALL_SCAN_MAX_DEPTH = 8;
const INSTALL_MAX_CANDIDATES = 200;
const INSTALL_SKIP_DIRS = new Set(['node_modules']);
const GITHUB_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const GIT_REF_RE = /^[A-Za-z0-9._\/-]+$/;
const TOKEN_RE = /^[a-f0-9]{24}$/;

/**
 * Accepts https://github.com/<owner>/<repo>[.git][/tree|blob/<ref>[/<path>]] (scheme optional).
 * The first segment after tree/blob is taken as the ref. A link does not say where a branch name with
 * "/" ends, so such links are settled with the remote's own refs, see resolveSlashRef.
 * A blob link to a file names the folder that holds it.
 */
export function parseGithubUrl(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (/^(www\.)?github\.com\//i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  let parts;
  try {
    parts = url.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  } catch {
    return null;
  }
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!GITHUB_SEGMENT_RE.test(owner) || !GITHUB_SEGMENT_RE.test(repo) || repo === '.' || repo === '..') {
    return null;
  }
  let ref = null;
  let rest = [];
  if (parts.length > 2) {
    const kind = parts[2];
    if ((kind !== 'tree' && kind !== 'blob') || parts.length < 4) return null;
    ref = parts[3];
    rest = parts.slice(4);
    if (kind === 'blob') rest = rest.slice(0, -1);
  }
  if (ref !== null && (!GIT_REF_RE.test(ref) || ref.includes('..') || ref.startsWith('-'))) return null;
  // Segments are decoded *after* splitting on "/", so `..%2F..%2Fsecret` arrives here as one
  // segment "../../secret". Refusing "/" inside a decoded segment keeps the sub-path from walking
  // out of the downloaded checkout (v1.0.0 review A#6 / D1).
  if (rest.some((seg) => seg === '.' || seg === '..' || seg.includes('/') || /[\u0000-\u001F\\]/.test(seg))) {
    return null;
  }
  const subPath = rest.join('/');
  const canonical =
    `https://github.com/${owner}/${repo}` + (ref ? `/tree/${ref}${subPath ? `/${subPath}` : ''}` : '');
  return { owner, repo, ref, path: subPath, url: canonical };
}

function githubRemoteUrl(owner, repo) {
  // Tests point this at a folder of bare repositories (file://...).
  const base = (process.env.ORCA_SKILL_GITHUB_BASE || 'https://github.com').replace(/\/+$/, '');
  return `${base}/${owner}/${repo}.git`;
}

/**
 * Files must arrive as the repository stores them. Git for Windows turns LF into CRLF on checkout
 * by default, and a shell script with CRLF does not run. `autocrlf` alone is not enough: with
 * `* text=auto` in .gitattributes, `eol` decides. A repository that asks for `eol=crlf` still gets
 * it, because attributes win over both settings.
 */
const GIT_KEEP_LINE_ENDINGS = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf'];

function runGitCommand(args, cwd) {
  // For every command, not only `clone`: `-c` before `clone` is not remembered by the new
  // repository, and the files are written by a separate `checkout`.
  return execFileSync('git', [...GIT_KEEP_LINE_ENDINGS, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
    env: {
      ...process.env,
      // Public repositories only: never wait for a password or use stored credentials.
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      SSH_ASKPASS: '',
      GCM_INTERACTIVE: 'never',
      // English messages, so failures can be recognized below.
      LC_ALL: 'C',
      LANGUAGE: '',
    },
  }).trim();
}

function gitFailureMessage(err) {
  if (err && err.code === 'ENOENT') return 'git is not installed on the server';
  if (err && err.signal === 'SIGTERM') return `git did not finish within ${GIT_TIMEOUT_MS / 1000} s`;
  const stderr = err && typeof err.stderr === 'string' ? err.stderr.trim() : '';
  const lines = stderr
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^(warning|hint):/i.test(l.trim()));
  return lines.slice(-3).join('\n') || (err && err.message) || String(err);
}

function downloadGithubSource(source, checkoutDir) {
  const remote = githubRemoteUrl(source.owner, source.repo);
  const isSha = source.ref !== null && /^[0-9a-f]{40}$/i.test(source.ref);
  const cloneArgs = ['-c', 'credential.helper=', 'clone', '--quiet', '--depth', '1', '--filter=blob:none', '--no-checkout'];
  if (source.ref && !isSha) cloneArgs.push('--branch', source.ref);
  cloneArgs.push('--', remote, checkoutDir);
  runGitCommand(cloneArgs, path.dirname(checkoutDir));
  let commitRef = 'HEAD';
  if (isSha) {
    runGitCommand(['-c', 'credential.helper=', 'fetch', '--quiet', '--depth', '1', 'origin', source.ref], checkoutDir);
    commitRef = 'FETCH_HEAD';
  }
  const commit = runGitCommand(['rev-parse', commitRef], checkoutDir);
  if (source.path) {
    runGitCommand(['sparse-checkout', 'set', '--no-cone', `/${source.path}/`], checkoutDir);
  }
  runGitCommand(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', commit], checkoutDir);
  return commit;
}

/**
 * `tree/feature/x/skills/a` may mean branch "feature" or "feature/x" or ... Ask the repository which
 * of the possible names exist and take the longest. Null when none does.
 */
function resolveSlashRef(source) {
  const segments = source.path.split('/').filter(Boolean);
  const candidates = segments
    .map((_, i) => ({ ref: [source.ref, ...segments.slice(0, i + 1)].join('/'), path: segments.slice(i + 1).join('/') }))
    .filter(({ ref }) => GIT_REF_RE.test(ref));
  if (candidates.length === 0) return null;
  const patterns = candidates.flatMap(({ ref }) => [`refs/heads/${ref}`, `refs/tags/${ref}`]);
  const out = runGitCommand(
    ['-c', 'credential.helper=', 'ls-remote', '--', githubRemoteUrl(source.owner, source.repo), ...patterns],
    undefined
  );
  const existing = new Set(out.split(/\r?\n/).map((line) => line.split('\t')[1]));
  const match = candidates.reverse().find(({ ref }) => existing.has(`refs/heads/${ref}`) || existing.has(`refs/tags/${ref}`));
  return match ? { ...source, ...match } : null;
}

const REF_NOT_FOUND_RE = /Remote branch .* not found|couldn't find remote ref|not our ref/i;

/** Download, retrying once with a branch name that contains "/". Returns { source, commit }. */
function downloadResolved(source, checkoutDir) {
  try {
    return { source, commit: downloadGithubSource(source, checkoutDir) };
  } catch (err) {
    if (!source.path || !REF_NOT_FOUND_RE.test((err && err.stderr) || '')) throw err;
    const resolved = resolveSlashRef(source);
    if (!resolved) throw err;
    rmDirBestEffort(checkoutDir);
    return { source: resolved, commit: downloadGithubSource(resolved, checkoutDir) };
  }
}

function pruneDownloads(libraryRoot, now = Date.now()) {
  const root = path.join(libraryRoot, DOWNLOADS_DIRNAME);
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    try {
      if (now - fs.lstatSync(full).mtimeMs > DOWNLOAD_TTL_MS) {
        rmDirBestEffort(full);
      }
    } catch {
      // best-effort cleanup
    }
  }
}

/**
 * Folders under `scopeDir` that hold a SKILL.md. A skill folder is not searched further, except
 * `scopeDir` itself: many repositories have a SKILL.md at the root *and* a skills/ folder, and
 * stopping at the root hid all the others. Each one is a candidate of its own; installing the root
 * skill still copies its whole folder, nested skills included, as its text may refer to them.
 */
function findSkillFolders(scopeDir) {
  const found = [];
  let truncated = false;
  function walk(dir, depth) {
    if (found.length >= INSTALL_MAX_CANDIDATES) {
      truncated = true;
      return;
    }
    let st;
    try {
      st = fs.lstatSync(path.join(dir, SKILL_FILENAME));
    } catch {
      st = null;
    }
    if (st && st.isFile()) {
      found.push(dir);
      if (dir !== scopeDir) return;
    }
    if (depth >= INSTALL_SCAN_MAX_DEPTH) return;
    let dirents;
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => cmpAscii(a.name, b.name));
    for (const d of dirents) {
      if (d.isDirectory() && !isGitMetadataEntry(d.name) && !INSTALL_SKIP_DIRS.has(d.name)) walk(path.join(dir, d.name), depth + 1);
    }
  }
  walk(scopeDir, 0);
  return { folders: found, truncated };
}

function describeCandidates(checkoutDir, scopeDir, source, libraryRoot) {
  const { folders, truncated } = findSkillFolders(scopeDir);
  const seen = new Set();
  const candidates = folders.map((dir) => {
    const relPath = toPosixPath(path.relative(checkoutDir, dir));
    let fm = { name: null, description: '' };
    try {
      fm = parseSkillFrontmatter(fs.readFileSync(path.join(dir, SKILL_FILENAME), 'utf8'));
    } catch {
      // unreadable SKILL.md: fall back to the folder name
    }
    const folderName = relPath ? path.posix.basename(relPath) : source.repo;
    const name = fm.name && isValidSkillName(fm.name) ? fm.name : folderName;
    const candidate = {
      name,
      displayName: fm.name || name,
      // Kept short: the panel reads this reply back through a terminal.
      description: (fm.description || '').slice(0, 300),
      path: relPath,
      fileCount: 0,
      totalBytes: 0,
      exists: false,
      problem: null,
    };
    if (!isValidSkillName(name)) {
      candidate.problem = makeError('INVALID_NAME', `"${name}" is not a valid skill name`, { name });
      return candidate;
    }
    if (seen.has(name)) {
      candidate.problem = makeError('DUPLICATE_NAME', `Another skill in this repository is also named "${name}"`, { name });
      return candidate;
    }
    seen.add(name);
    try {
      fs.lstatSync(getExpectedSkillDir(libraryRoot, name));
      candidate.exists = true;
    } catch {
      candidate.exists = false;
    }
    const scan = scanImportSource(fs.realpathSync(dir));
    if (scan.ok) {
      candidate.fileCount = scan.fileCount;
      candidate.totalBytes = scan.totalBytes;
    } else {
      candidate.problem = scan.error;
    }
    return candidate;
  });
  return { candidates, truncated };
}

function installPayload(base, extra) {
  return { ok: false, command: 'install', ...base, ...extra };
}

function cmdInstallScan({ workspace, library, url }) {
  const base = { workspace, library, phase: 'scan' };
  let source = parseGithubUrl(url);
  if (!source) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: installPayload(base, {
        errors: [
          makeError(
            'INVALID_URL',
            `Not a GitHub repository link: ${JSON.stringify(url ?? '')}. Expected https://github.com/<owner>/<repo>[/tree/<ref>/<path>]`
          ),
        ],
      }),
    };
  }

  pruneDownloads(library);
  const token = crypto.randomBytes(12).toString('hex');
  const downloadDir = path.join(library, DOWNLOADS_DIRNAME, token);
  const checkoutDir = path.join(downloadDir, 'checkout');
  fs.mkdirSync(downloadDir, { recursive: true });

  let commit;
  try {
    ({ source, commit } = downloadResolved(source, checkoutDir));
  } catch (err) {
    rmDirBestEffort(downloadDir);
    const stderr = err && typeof err.stderr === 'string' ? err.stderr : '';
    let code = 'DOWNLOAD_FAILED';
    if (err && err.code === 'ENOENT') code = 'GIT_NOT_FOUND';
    // GitHub answers a missing and a private repository alike: it asks for credentials.
    else if (/could not read Username|Authentication failed|Repository not found|terminal prompts disabled/i.test(stderr)) {
      code = 'REPO_NOT_FOUND';
    } else if (REF_NOT_FOUND_RE.test(stderr)) code = 'REF_NOT_FOUND';
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: installPayload(base, {
        source: { ...source, commit: null },
        errors: [
          makeError(
            code,
            code === 'REF_NOT_FOUND' && source.path
              ? `No branch or tag of ${source.owner}/${source.repo} matches the start of "${source.ref}/${source.path}"`
              : `Could not download ${source.url}: ${gitFailureMessage(err)}`
          ),
        ],
      }),
    };
  }

  const fullSource = { ...source, commit };
  const scopeDir = source.path ? path.join(checkoutDir, ...source.path.split('/')) : checkoutDir;
  let scopeOk = false;
  try {
    // Second line of defence next to parseGithubUrl: the folder to scan must resolve inside the
    // checkout (also catches a symlinked folder in the repository pointing elsewhere).
    scopeOk =
      fs.lstatSync(scopeDir).isDirectory() &&
      isPathInside(canonicalPath(fs.realpathSync(checkoutDir)), canonicalPath(fs.realpathSync(scopeDir)));
  } catch {
    scopeOk = false;
  }
  if (!scopeOk) {
    rmDirBestEffort(downloadDir);
    return {
      exitCode: EXIT_CODES.NOT_FOUND,
      payload: installPayload(base, {
        source: fullSource,
        errors: [makeError('PATH_NOT_FOUND', `"${source.path}" is not a folder in ${source.owner}/${source.repo}`)],
      }),
    };
  }

  const { candidates, truncated } = describeCandidates(checkoutDir, scopeDir, source, library);
  if (candidates.length === 0) {
    rmDirBestEffort(downloadDir);
  } else {
    writeFileAtomic(
      path.join(downloadDir, 'download.json'),
      JSON.stringify({ version: 1, source: fullSource, candidates: candidates.map((c) => ({ name: c.name, path: c.path })) }, null, 2) + '\n'
    );
  }

  return {
    exitCode: EXIT_CODES.OK,
    payload: {
      ok: true,
      command: 'install',
      workspace,
      library,
      phase: 'scan',
      token: candidates.length > 0 ? token : null,
      source: fullSource,
      candidates,
      truncated,
      errors: [],
    },
  };
}

/** After a skill is replaced, rebuild its copies (mirrors) wherever it is enabled. */
function resyncReplacedSkill(library, home, name) {
  return resyncSkillMirrors(library, home, name).errors;
}

function recordInstallSource(library, installedNames, source, at) {
  const meta = readLibraryMeta(library);
  if (!meta.ok) return [meta.error];
  const nextData = { ...meta.data, version: META_VERSION, skills: { ...meta.data.skills } };
  for (const { name, path: relPath } of installedNames) {
    const existing =
      nextData.skills[name] && typeof nextData.skills[name] === 'object' && !Array.isArray(nextData.skills[name])
        ? nextData.skills[name]
        : {};
    nextData.skills[name] = {
      ...existing,
      source: {
        type: 'github',
        repo: `${source.owner}/${source.repo}`,
        ref: source.ref,
        path: relPath,
        commit: source.commit,
        url: source.url,
        installedAt: at,
      },
    };
  }
  try {
    writeLibraryMeta(library, nextData);
    return [];
  } catch (err) {
    return [makeError('IO_ERROR', `Installed, but could not record the source: ${err.message}`)];
  }
}

function cmdInstallFrom({ workspace, library, home, token, names, replace }) {
  const base = { workspace, library, phase: 'install', installed: [], failed: [] };
  if (!TOKEN_RE.test(token || '')) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: installPayload(base, { errors: [makeError('USAGE_ERROR', 'Invalid --from token')] }),
    };
  }
  if (names.length === 0) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: installPayload(base, { errors: [makeError('USAGE_ERROR', 'install --from requires at least one skill name')] }),
    };
  }
  const downloadDir = path.join(library, DOWNLOADS_DIRNAME, token);
  let info;
  try {
    info = JSON.parse(fs.readFileSync(path.join(downloadDir, 'download.json'), 'utf8'));
  } catch {
    return {
      exitCode: EXIT_CODES.NOT_FOUND,
      payload: installPayload(base, {
        errors: [makeError('DOWNLOAD_EXPIRED', 'The download is gone (it is kept for one hour). Check the link again.')],
      }),
    };
  }

  const checkoutDir = path.join(downloadDir, 'checkout');
  const byName = new Map((info.candidates || []).map((c) => [c.name, c]));
  const installed = [];
  const failed = [];
  const errors = [];
  for (const name of [...new Set(names)]) {
    const candidate = byName.get(name);
    if (!candidate) {
      const error = makeError('NOT_IN_DOWNLOAD', `"${name}" was not found in this download`, { name });
      failed.push({ name, error });
      errors.push(error);
      continue;
    }
    const sourcePath = candidate.path ? path.join(checkoutDir, ...candidate.path.split('/')) : checkoutDir;
    const res = cmdImport({ workspace, library, home, sourcePath, explicitName: name, replace });
    if (res.payload.ok || res.payload.replaced) {
      // A resync failure after a successful replace still counts as installed (v1.0.0 review A#10).
      if (!res.payload.ok) errors.push(...(res.payload.errors || []));
      installed.push({
        name,
        path: candidate.path,
        replaced: res.payload.replaced,
        trashedPath: res.payload.trashedPath,
        fileCount: res.payload.fileCount,
      });
    } else {
      const error = res.payload.errors[0] || makeError('IO_ERROR', `Failed to install "${name}"`, { name });
      failed.push({ name, error });
      errors.push(error);
    }
  }

  if (installed.length > 0) {
    errors.push(...recordInstallSource(library, installed, info.source, new Date().toISOString()));
  }
  rmDirBestEffort(downloadDir);

  const exitCode =
    failed.length === 0 ? (errors.length === 0 ? EXIT_CODES.OK : EXIT_CODES.PARTIAL) : installed.length > 0 ? EXIT_CODES.PARTIAL : EXIT_CODES.FAILURE;
  return {
    exitCode,
    payload: {
      ok: failed.length === 0,
      command: 'install',
      workspace,
      library,
      phase: 'install',
      source: info.source,
      installed,
      failed,
      errors,
    },
  };
}

// ---------------------------------------------------------------------------
// Doctor command
// ---------------------------------------------------------------------------

/** What to run about an edited copy, appended to its issue so the CLI output is actionable. */
function modifiedHint(name, isGlobal) {
  const cmd = isGlobal ? `global resolve ${name}` : `disable ${name}`;
  return `; decide with "orca-skill ${cmd} --modified trash|keep"`;
}

function scanDoctorIssues(workspace, library, record) {
  const libSkills = readLibrarySkills(library);
  const enabledMap = record.enabled || {};
  const enabledNames = Object.keys(enabledMap).sort(cmpAscii);
  const enabledSet = new Set(enabledNames);
  const issues = [];

  // 1. Check every skill listed in record.enabled
  for (const name of enabledNames) {
    const inLibrary = libSkills.has(name);
    // Including the primary folder of an aliased one: the entry of a shared folder lives there.
    const desiredDirs = dirsForAgentsIn(workspace, enabledMap[name]);

    if (!inLibrary) {
      issues.push({
        type: 'missing_from_library',
        code: 'SKILL_MISSING_FROM_LIBRARY',
        name,
        path: getExpectedSkillDir(library, name),
        message: `Skill "${name}" is enabled in ${RECORD_FILENAME} but missing from library`,
        fixable: false,
      });
    }

    for (const target of TARGETS) {
      const info = inspectLink(workspace, library, target, name);
      // Aliased folders mirror their primary folder, which is checked on its own.
      if (info.alias) continue;
      // What this folder really holds: mirrors in a folder shared with a mirror folder.
      const mode = info.mode;
      const modeFields = { mode };
      if (info.hardlinked !== undefined) modeFields.hardlinked = info.hardlinked;

      if (desiredDirs.has(target.dir)) {
        if (inLibrary) {
          if (info.status === 'linked') continue;
          if (info.status === 'missing') {
            issues.push({
              type: 'missing_link',
              code: 'MISSING_LINK',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              message: `Skill "${name}" is enabled in record but link is missing at ${info.path}`,
              fixable: true,
            });
          } else if (info.status === 'broken') {
            issues.push({
              type: 'broken_link',
              code: 'BROKEN_LINK',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              detail: info.detail,
              message: `Broken ${mode} for "${name}" at ${info.path} (${info.detail || 'broken'})`,
              fixable: Boolean(info.owned && !info.userModified),
              inRecord: true,
            });
          } else if (info.status === 'conflict') {
            issues.push({
              type: 'conflict',
              code: 'LINK_CONFLICT',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              detail: info.detail,
              ...(info.userModified ? { userModified: true } : {}),
              ...(info.possibleLeftover ? { possibleLeftover: true } : {}),
              message: `Conflict for "${name}" at ${info.path} (${info.detail || 'conflict'})${info.userModified ? modifiedHint(name, false) : ''}`,
              fixable: false,
            });
          }
        } else {
          // Skill missing from library: report dangling/broken/conflict links if any
          if (info.status === 'broken') {
            issues.push({
              type: 'broken_link',
              code: 'BROKEN_LINK',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              detail: info.detail,
              message: `Broken ${mode} for removed skill "${name}" at ${info.path}`,
              fixable: false,
            });
          } else if (info.status === 'conflict') {
            issues.push({
              type: 'conflict',
              code: 'LINK_CONFLICT',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              detail: info.detail,
              ...(info.userModified ? { userModified: true } : {}),
              ...(info.possibleLeftover ? { possibleLeftover: true } : {}),
              message: `Conflict for "${name}" at ${info.path} (${info.detail || 'conflict'})${info.userModified ? modifiedHint(name, false) : ''}`,
              fixable: false,
            });
          }
        }
      } else {
        // Target dir is not desired for this skill's agent set: flag stray managed entries we own
        if (info.status === 'missing') continue;
        // A symlink into the library in a shared folder that the record does not use for this skill
        // may be the user's own: nothing records it, so it is neither reported nor fixed.
        if (info.legacySymlink && info.sharedFolder) continue;
        if (info.userModified) {
          issues.push({
            type: 'conflict',
            code: 'LINK_CONFLICT',
            name,
            target: target.dir,
            ...modeFields,
            path: info.path,
            detail: info.detail || 'mirror modified by user',
            userModified: true,
            message: `Unneeded mirror for "${name}" at ${info.path} was modified by user; left untouched${modifiedHint(name, false)}`,
            fixable: false,
          });
        } else if (info.owned && info.status === 'broken') {
          issues.push({
            type: 'broken_link',
            code: 'BROKEN_LINK',
            name,
            target: target.dir,
            ...modeFields,
            path: info.path,
            detail: info.detail,
            message: `Broken unneeded library ${mode} at ${info.path}`,
            fixable: true,
            inRecord: false,
          });
        } else if (info.owned && info.status === 'linked') {
          issues.push({
            type: 'unrecorded_link',
            code: 'UNRECORDED_LINK',
            name,
            target: target.dir,
            ...modeFields,
            path: info.path,
            message: `Library ${mode} at ${info.path} is not enabled for this target in ${RECORD_FILENAME}`,
            fixable: true,
            inRecord: false,
          });
        }
      }
    }
  }

  // 2. Scan target directories for OUR managed entries (symlinks or mirrors) not listed in record.enabled
  for (const target of TARGETS) {
    const dirPath = path.join(workspace, target.dir);
    let dirents;
    try {
      dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      if (enabledSet.has(d.name)) continue;
      const check = inspectManagedTargetEntry(workspace, library, target, d.name);
      if (!check.managed) continue;
      // A symlink into the library in a folder that is a mirror folder only because it is shared
      // may have been made by hand, and nothing records it: leave it alone.
      if (check.sharedFolderSymlink) continue;

      const mode = check.mode;
      const modeFields = { mode };
      if (check.hardlinked !== undefined) modeFields.hardlinked = check.hardlinked;

      if (check.userModified) {
        issues.push({
          type: 'conflict',
          code: 'LINK_CONFLICT',
          name: d.name,
          target: target.dir,
          ...modeFields,
          path: check.path,
          detail: check.detail || 'mirror modified by user',
          userModified: true,
          message: `Unrecorded mirror at ${check.path} was modified by user; left untouched${modifiedHint(d.name, false)}`,
          fixable: false,
        });
      } else if (check.broken) {
        issues.push({
          type: 'broken_link',
          code: 'BROKEN_LINK',
          name: d.name,
          target: target.dir,
          ...modeFields,
          path: check.path,
          detail: check.detail,
          message: `Broken unrecorded library ${mode} at ${check.path}`,
          fixable: true,
          inRecord: false,
        });
      } else {
        issues.push({
          type: 'unrecorded_link',
          code: 'UNRECORDED_LINK',
          name: d.name,
          target: target.dir,
          ...modeFields,
          path: check.path,
          message: `Library ${mode} at ${check.path} is not listed in ${RECORD_FILENAME}`,
          fixable: true,
          inRecord: false,
        });
      }
    }
  }

  return issues;
}

function scanGlobalDoctorIssues(library, home, metaData) {
  const libSkills = readLibrarySkills(library);
  const desiredNames = Array.from(libSkills.keys())
    .filter((name) => globalTargetsFor(metaData, name).length > 0)
    .sort(cmpAscii);
  const desiredSet = new Set(desiredNames);
  const issues = [];

  // 1. Check desired global skills across the selected global dirs
  for (const name of desiredNames) {
    // Global folders that are one physical folder hold one entry: report it once.
    const seenEntries = new Set();
    for (const gTarget of globalTargetsFor(metaData, name)) {
      const info = inspectGlobalLink(home, library, gTarget, name);
      const modeFields = { mode: info.mode };
      if (info.status !== 'linked') {
        const entryKey = entryPhysicalKey(home, gTarget.relDir, name);
        if (seenEntries.has(entryKey)) continue;
        seenEntries.add(entryKey);
      }
      if (info.hardlinked !== undefined) modeFields.hardlinked = info.hardlinked;

      if (info.status === 'linked') continue;
      if (info.status === 'missing') {
        issues.push({
          type: 'missing_link',
          code: 'MISSING_LINK',
          scope: 'global',
          name,
          target: gTarget.key,
          ...modeFields,
          path: info.path,
          message: `Global skill "${name}" is missing link at ${info.path}`,
          fixable: true,
        });
      } else if (info.status === 'broken') {
        issues.push({
          type: 'broken_link',
          code: 'BROKEN_LINK',
          scope: 'global',
          name,
          target: gTarget.key,
          ...modeFields,
          path: info.path,
          detail: info.detail,
          message: `Broken global ${info.mode} for "${name}" at ${info.path} (${info.detail || 'broken'})`,
          fixable: Boolean(info.owned && !info.userModified),
        });
      } else if (info.status === 'conflict') {
        issues.push({
          type: 'conflict',
          code: 'LINK_CONFLICT',
          scope: 'global',
          name,
          target: gTarget.key,
          ...modeFields,
          path: info.path,
          detail: info.detail,
          ...(info.userModified ? { userModified: true } : {}),
          ...(info.possibleLeftover ? { possibleLeftover: true } : {}),
          message: `Global conflict for "${name}" at ${info.path} (${info.detail || 'conflict'})${info.userModified ? modifiedHint(name, true) : ''}`,
          fixable: false,
        });
      }
    }
  }

  // 2. Scan global dirs for OUR managed entries that are not desired (never touch/flag foreign entries)
  for (const gTarget of ALL_GLOBAL_TARGETS) {
    const dirPath = path.join(home, gTarget.relDir);
    let dirents;
    try {
      dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      if (desiredSet.has(d.name) && isGlobalEntryWanted(home, gTarget, d.name, globalTargetsFor(metaData, d.name))) continue;

      const check = inspectManagedTargetEntry(
        home,
        library,
        { dir: gTarget.relDir, mode: gTarget.mode },
        d.name
      );
      if (!check.managed) continue;
      // See the project scan above: a symlink in a shared folder may be the user's own.
      if (check.sharedFolderSymlink) continue;

      const modeFields = { mode: check.mode };
      if (check.hardlinked !== undefined) modeFields.hardlinked = check.hardlinked;

      if (check.userModified) {
        issues.push({
          type: 'conflict',
          code: 'LINK_CONFLICT',
          scope: 'global',
          name: d.name,
          target: gTarget.key,
          ...modeFields,
          path: check.path,
          detail: check.detail || 'mirror modified by user',
          userModified: true,
          message: `Global mirror at ${check.path} is no longer global and was modified by user; left untouched${modifiedHint(d.name, true)}`,
          fixable: false,
        });
      } else if (check.broken) {
        issues.push({
          type: 'broken_link',
          code: 'BROKEN_LINK',
          scope: 'global',
          name: d.name,
          target: gTarget.key,
          ...modeFields,
          path: check.path,
          detail: check.detail,
          message: `Broken stale global library ${check.mode} at ${check.path}`,
          fixable: true,
        });
      } else {
        issues.push({
          type: 'unrecorded_link',
          code: 'UNRECORDED_LINK',
          scope: 'global',
          name: d.name,
          target: gTarget.key,
          ...modeFields,
          path: check.path,
          message: isSkillGlobalOff(metaData, d.name)
            ? `Global library ${check.mode} at ${check.path} belongs to a skill that is turned off globally`
            : `Global library ${check.mode} at ${check.path} is not in any global category`,
          fixable: true,
        });
      }
    }
  }

  return issues;
}

function cmdDoctor({ workspace, library, home, fix, modified }) {
  let rec = readRecord(workspace);
  if (!rec.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'doctor',
        workspace,
        library,
        fix,
        healthy: false,
        targets: TARGETS,
        issues: [],
        fixed: [],
        errors: [rec.error],
      },
    };
  }

  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'doctor',
        workspace,
        library,
        fix,
        healthy: false,
        targets: TARGETS,
        issues: [],
        fixed: [],
        errors: [metaRes.error],
      },
    };
  }

  const fixed = [];
  const runtimeErrors = [];
  let gitExclude = { updated: false, path: null, entries: [] };
  let globalSyncResult = null;

  if (fix) {
    // `--fix --modified` first settles every edited copy, exactly like `disable --modified` (this
    // workspace) and `global resolve --modified` (global folders) would, one skill at a time. A
    // plain --fix leaves edited copies alone and only reports them.
    if (modified) {
      const editedNames = [
        ...new Set(scanDoctorIssues(workspace, library, rec.record).filter((i) => i.userModified).map((i) => i.name)),
      ];
      const action = modified === 'trash' ? 'trashed_modified' : 'kept_modified';
      if (editedNames.length > 0) {
        const { payload } = cmdDisable({ workspace, library, names: editedNames, modified });
        runtimeErrors.push(...payload.errors.filter((e) => e.code !== 'LINK_CONFLICT'));
        for (const res of payload.results) {
          for (const [dir, link] of Object.entries(res.links)) {
            if (link.action === 'trashed' || link.action === 'kept') {
              fixed.push({ action, name: res.name, target: dir, mode: link.mode, path: link.path });
            }
          }
        }
        const after = readRecord(workspace);
        if (after.ok) rec = after;
      }
      for (const issue of scanGlobalDoctorIssues(library, home, metaRes.data)) {
        if (!issue.userModified) continue;
        try {
          settleModifiedMirror(library, issue.name, issue.path, modified, { target: issue.target });
          fixed.push({ action, scope: 'global', name: issue.name, target: issue.target, mode: issue.mode, path: issue.path });
        } catch (err) {
          runtimeErrors.push(
            ioError(`Failed to ${modified} the edited copy at ${issue.path}`, err, { name: issue.name, path: issue.path })
          );
        }
      }
    }

    // Then refresh stale mirrors across ALL registered workspaces and global targets
    const libSkills = readLibrarySkills(library);
    const reg = readWorkspaceRegistry(library);
    const regWorkspaces = reg.ok ? reg.workspaces : [];
    const extraWorkspaces = rec.exists ? [workspace] : [];
    const staleNames = findStaleMirrorSkills({
      library,
      home,
      libSkills,
      metaData: metaRes.data,
      extraWorkspaces,
      workspaces: regWorkspaces,
    });
    for (const staleName of staleNames) {
      const resynced = resyncSkillMirrors(library, home, staleName, {
        extraWorkspaces,
        onlyStale: true,
        metaData: metaRes.data,
        workspaces: regWorkspaces,
      });
      for (const item of resynced.rebuilt) {
        const entry = {
          action: 'recreated_link',
          name: staleName,
          target: item.target,
          mode: item.mode,
          ...(item.hardlinked !== undefined ? { hardlinked: item.hardlinked } : {}),
          path: item.path,
        };
        if (item.scope === 'global') {
          entry.scope = 'global';
        } else if (item.workspace && !pathsEqual(item.workspace, workspace)) {
          entry.scope = 'workspace';
          entry.workspace = item.workspace;
        }
        fixed.push(entry);
      }
      for (const item of resynced.removed) {
        fixed.push({
          action: 'removed_link',
          name: staleName,
          target: item.target,
          mode: item.mode,
          path: item.path,
          ...(pathsEqual(item.workspace, workspace) ? {} : { scope: 'workspace', workspace: item.workspace }),
        });
      }
      for (const err of resynced.errors) {
        if (err.code !== 'LINK_CONFLICT') {
          runtimeErrors.push(err);
        }
      }
    }

    // Run global sync next (also cleans now-global skills from registered workspaces + current workspace if recorded)
    globalSyncResult = syncGlobalSkills(library, home, metaRes.data, {
      extraWorkspaces: rec.exists ? [workspace] : [],
    });
    for (const item of globalSyncResult.linked) {
      fixed.push({
        action: 'created_link',
        scope: 'global',
        name: item.name,
        target: item.dir,
        mode: item.mode,
        ...(item.hardlinked !== undefined ? { hardlinked: item.hardlinked } : {}),
        path: item.path,
      });
    }
    for (const item of globalSyncResult.removed) {
      fixed.push({
        action: 'removed_link',
        scope: 'global',
        name: item.name,
        target: item.dir,
        mode: item.mode,
        path: item.path,
      });
    }
    for (const err of globalSyncResult.errors) {
      if (err.code !== 'LINK_CONFLICT') {
        runtimeErrors.push(err);
      }
    }

    // Re-read record in case global sync cleaned now-global skills from this workspace
    const refreshedRec = readRecord(workspace);
    if (refreshedRec.ok) {
      rec = refreshedRec;
    } else {
      runtimeErrors.push(refreshedRec.error);
    }

    const initialIssues = scanDoctorIssues(workspace, library, rec.record);
    for (const issue of initialIssues) {
      if (!issue.fixable) continue;
      const target = getTargetByDir(issue.target);
      if (!target) continue;
      // A folder shared with a mirror folder holds mirrors (effectiveTargetMode).
      const targetMode = effectiveTargetMode(workspace, target.dir, target.mode);

      if (issue.type === 'missing_link') {
        const expectedTarget = canonicalPath(getExpectedSkillDir(library, issue.name));
        try {
          if (targetMode === 'mirror') {
            const created = buildAndInstallMirror(path.dirname(issue.path), issue.name, expectedTarget);
            fixed.push({
              action: 'created_link',
              name: issue.name,
              target: issue.target,
              mode: 'mirror',
              hardlinked: created.hardlinked,
              path: issue.path,
            });
          } else {
            fs.mkdirSync(path.dirname(issue.path), { recursive: true });
            fs.symlinkSync(expectedTarget, issue.path, 'dir');
            fixed.push({
              action: 'created_link',
              name: issue.name,
              target: issue.target,
              mode: 'symlink',
              path: issue.path,
            });
          }
        } catch (err) {
          runtimeErrors.push(ioError(`Failed to create ${targetMode} ${issue.path}`, err, { name: issue.name, path: issue.path }));
        }
      } else if (issue.type === 'broken_link' && issue.inRecord) {
        // Re-sync mirror or migrate legacy symlink for an enabled skill
        const expectedTarget = canonicalPath(getExpectedSkillDir(library, issue.name));
        const info = inspectLink(workspace, library, target, issue.name);
        if (targetMode === 'mirror' && info.owned && !info.userModified) {
          try {
            const synced = buildAndInstallMirror(path.dirname(issue.path), issue.name, expectedTarget);
            fixed.push({
              action: 'recreated_link',
              name: issue.name,
              target: issue.target,
              mode: 'mirror',
              hardlinked: synced.hardlinked,
              path: issue.path,
            });
          } catch (err) {
            runtimeErrors.push(ioError(`Failed to sync mirror ${issue.path}`, err, { name: issue.name, path: issue.path }));
          }
        } else if (targetMode === 'symlink' && info.owned) {
          // Our own link that leads nowhere: make it anew.
          try {
            unlinkSyncSafe(issue.path);
            fs.symlinkSync(expectedTarget, issue.path, 'dir');
            fixed.push({ action: 'recreated_link', name: issue.name, target: issue.target, mode: 'symlink', path: issue.path });
          } catch (err) {
            runtimeErrors.push(ioError(`Failed to repair ${issue.path}`, err, { name: issue.name, path: issue.path }));
          }
        }
      } else if (issue.type === 'unrecorded_link' || issue.type === 'broken_link') {
        // Double-check it is still managed and unmodified before removing
        const check = inspectManagedTargetEntry(workspace, library, target, issue.name);
        if (check.managed && !check.userModified) {
          try {
            removeManagedEntry(issue.path, { isMirror: check.isMirror, legacySymlink: check.legacySymlink });
            fixed.push({
              action: 'removed_link',
              name: issue.name,
              target: issue.target,
              mode: check.mode,
              path: issue.path,
            });
          } catch (err) {
            runtimeErrors.push(ioError(`Failed to remove ${check.mode} ${issue.path}`, err, { name: issue.name, path: issue.path }));
          }
        }
      }
    }

    try {
      registerWorkspace(library, workspace);
    } catch {
      // best-effort registry update
    }

    try {
      gitExclude = updateGitExclude(workspace, library);
    } catch (err) {
      runtimeErrors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude: ${err.message}`));
    }
  }

  const remainingIssues = [
    ...scanDoctorIssues(workspace, library, rec.record),
    ...scanGlobalDoctorIssues(library, home, metaRes.data),
  ];
  const errors = [
    ...runtimeErrors,
    ...remainingIssues.map((iss) =>
      makeError(iss.code, iss.message, { name: iss.name, path: iss.path })
    ),
  ];

  const healthy = remainingIssues.length === 0 && runtimeErrors.length === 0;
  const exitCode =
    runtimeErrors.length > 0
      ? EXIT_CODES.FAILURE
      : remainingIssues.length > 0
        ? EXIT_CODES.PARTIAL
        : EXIT_CODES.OK;

  const payload = {
    ok: healthy,
    command: 'doctor',
    workspace,
    library,
    fix,
    healthy,
    targets: TARGETS,
    record: {
      path: rec.path,
      exists: rec.exists,
      version: rec.record.version,
      enabled: rec.record.enabled,
    },
    issues: remainingIssues.map(({ code: _code, inRecord: _inRecord, ...rest }) => rest),
    fixed,
    gitExclude,
    errors,
  };
  if (globalSyncResult) {
    payload.globalSync = {
      globalCategories: globalSyncResult.globalCategories,
      linked: globalSyncResult.linked,
      removed: globalSyncResult.removed,
      conflicts: globalSyncResult.conflicts,
      workspacesCleaned: globalSyncResult.workspacesCleaned,
    };
  }

  return {
    exitCode,
    payload,
  };
}

// ---------------------------------------------------------------------------
// Global command
// ---------------------------------------------------------------------------

function cmdGlobal({ workspace, library, home, args, modified }) {
  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'global',
        action: args[0] || 'status',
        workspace,
        library,
        home,
        globalCategories: [],
        errors: [metaRes.error],
      },
    };
  }

  // `orca-skill global [--json | --frame <nonce>]`
  if (args.length === 0) {
    const globalCategories = getGlobalCategoriesFromMeta(metaRes.data);
    const libSkills = readLibrarySkills(library);
    const desiredNames = Array.from(libSkills.keys())
      .filter((name) => globalTargetsFor(metaRes.data, name).length > 0)
      .sort(cmpAscii);

    const conflicts = [];
    const skills = desiredNames.map((name) => {
      const links = {};
      for (const gTarget of globalTargetsFor(metaRes.data, name)) {
        const info = inspectGlobalLink(home, library, gTarget, name);
        links[gTarget.key] = serializeLinkInfo(info);
        if (info.status === 'conflict') {
          conflicts.push({
            name,
            dir: gTarget.key,
            path: info.path,
            detail: info.detail || 'conflict',
          });
        }
      }
      return {
        name,
        tags: getSkillTagsFromMeta(metaRes.data, name),
        links,
      };
    });

    return {
      exitCode: EXIT_CODES.OK,
      payload: {
        ok: true,
        command: 'global',
        action: 'status',
        workspace,
        library,
        home,
        globalCategories,
        skills,
        conflicts,
        errors: [],
      },
    };
  }

  const sub = args[0];

  // `orca-skill global sync`
  if (sub === 'sync') {
    if (args.length !== 1) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'global',
          action: 'sync',
          workspace,
          library,
          home,
          globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [makeError('USAGE_ERROR', 'global sync does not accept extra arguments')],
        },
      };
    }

    const syncRes = syncGlobalSkills(library, home, metaRes.data);
    const exitCode = chooseExitCode(syncRes.errors);
    return {
      exitCode,
      payload: {
        ok: exitCode === EXIT_CODES.OK,
        command: 'global',
        action: 'sync',
        workspace,
        library,
        home,
        globalCategories: syncRes.globalCategories,
        linked: syncRes.linked,
        removed: syncRes.removed,
        conflicts: syncRes.conflicts,
        workspacesCleaned: syncRes.workspacesCleaned,
        errors: syncRes.errors,
      },
    };
  }

  // `orca-skill global resolve <name> --modified trash|keep`: decide about edited global copies of
  // one skill. `disable --modified` does the same for the copies inside a workspace.
  if (sub === 'resolve') {
    const name = args[1];
    const base = { command: 'global', action: 'resolve', name: name || null, workspace, library, home };
    if (args.length !== 2 || !isValidSkillName(name) || !modified) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          ...base,
          settled: [],
          errors: [makeError('USAGE_ERROR', 'Usage: global resolve <skill-name> --modified trash|keep|restore')],
        },
      };
    }
    const settled = [];
    const errors = [];
    // `restore` touches only the folders the skill is global in; nothing else is synced.
    if (modified === 'restore') {
      if (!readLibrarySkills(library).has(name)) {
        errors.push(makeError('SKILL_NOT_FOUND', `Skill "${name}" is not in the library`, { name }));
      }
      for (const gTarget of errors.length ? [] : globalTargetsFor(metaRes.data, name)) {
        const info = inspectGlobalLink(home, library, gTarget, name);
        if (!info.userModified) continue;
        try {
          settled.push(restoreModifiedMirror(library, name, info.path, { target: gTarget.key }));
        } catch (err) {
          if (err.settled) settled.push(err.settled);
          errors.push(ioError(`Failed to restore ${info.path}`, err, { name, path: info.path }));
        }
      }
      const exitCode = chooseExitCode(errors);
      return {
        exitCode,
        payload: { ok: exitCode === EXIT_CODES.OK, ...base, settled, linked: [], removed: [], errors },
      };
    }
    for (const gTarget of ALL_GLOBAL_TARGETS) {
      const info = inspectGlobalLink(home, library, gTarget, name);
      if (!info.userModified) continue;
      try {
        settled.push(settleModifiedMirror(library, name, info.path, modified, { target: gTarget.key }));
      } catch (err) {
        errors.push(ioError(`Failed to ${modified} the edited copy at ${info.path}`, err, { name, path: info.path }));
      }
    }
    // Put the library version back where a trashed copy was, if the skill is still global. Folders
    // just kept are the user's own now; reporting them as conflicts would contradict their choice.
    // By the physical entry: global folders that are one folder show the same entry under several paths.
    const kept = new Set(settled.filter((s) => s.action === 'kept').map((s) => physicalEntryPath(s.path)));
    const syncRes = syncGlobalSkills(library, home, metaRes.data, { onlyName: name });
    errors.push(...syncRes.errors.filter((e) => !(e.code === 'LINK_CONFLICT' && kept.has(physicalEntryPath(e.path)))));
    const exitCode = chooseExitCode(errors);
    return {
      exitCode,
      payload: { ok: exitCode === EXIT_CODES.OK, ...base, settled, linked: syncRes.linked, removed: syncRes.removed, errors },
    };
  }

  // `orca-skill global skill <name> off|on`: one skill of a global category, turned off everywhere
  // or back to what its categories and imported links say.
  if (sub === 'skill') {
    return cmdGlobalSkill({ workspace, library, home, args, modified, metaData: metaRes.data });
  }

  // `orca-skill global set <category> on|off`
  if (sub === 'set') {
    if (args.length !== 3) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'global',
          action: 'set',
          workspace,
          library,
          home,
          globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [makeError('USAGE_ERROR', 'Usage: global set <category> on|off')],
        },
      };
    }

    const rawCategory = args[1];
    const mode = args[2];
    if (mode !== 'on' && mode !== 'off') {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'global',
          action: 'set',
          workspace,
          library,
          home,
          globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [makeError('USAGE_ERROR', `Invalid mode "${mode}": expected "on" or "off"`)],
        },
      };
    }

    const catCheck = validateSingleTag(rawCategory);
    if (!catCheck.ok) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'global',
          action: 'set',
          workspace,
          library,
          home,
          globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [catCheck.error],
        },
      };
    }

    const category = catCheck.tag;
    const currentCats = getGlobalCategoriesFromMeta(metaRes.data);
    let nextCats;
    if (mode === 'on') {
      nextCats = currentCats.includes(category) ? [...currentCats] : [...currentCats, category];
    } else {
      nextCats = currentCats.filter((c) => c !== category);
    }

    const nextData = {
      ...metaRes.data,
      version: META_VERSION,
      globalCategories: nextCats,
      skills: { ...metaRes.data.skills },
    };

    try {
      writeLibraryMeta(library, nextData);
    } catch (err) {
      return {
        exitCode: EXIT_CODES.FAILURE,
        payload: {
          ok: false,
          command: 'global',
          action: 'set',
          category,
          enabled: mode === 'on',
          workspace,
          library,
          home,
          globalCategories: currentCats,
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [makeError('IO_ERROR', `Failed to write ${getMetaPath(library)}: ${err.message}`, { path: getMetaPath(library) })],
        },
      };
    }

    const syncRes = syncGlobalSkills(library, home, nextData);
    const exitCode = chooseExitCode(syncRes.errors);
    return {
      exitCode,
      payload: {
        ok: exitCode === EXIT_CODES.OK,
        command: 'global',
        action: 'set',
        category,
        enabled: mode === 'on',
        workspace,
        library,
        home,
        globalCategories: syncRes.globalCategories,
        linked: syncRes.linked,
        removed: syncRes.removed,
        conflicts: syncRes.conflicts,
        workspacesCleaned: syncRes.workspacesCleaned,
        errors: syncRes.errors,
      },
    };
  }

  return {
    exitCode: EXIT_CODES.USAGE,
    payload: {
      ok: false,
      command: 'global',
      action: sub,
      workspace,
      library,
      home,
      globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
      errors: [makeError('USAGE_ERROR', `Unknown global subcommand "${sub}". Expected: global, global set <category> on|off, global skill <skill-name> off|on, global sync, or global resolve <skill-name> --modified trash|keep`)],
    },
  };
}

function cmdGlobalSkill({ workspace, library, home, args, modified, metaData }) {
  const [, name, mode] = args;
  const wasOff = isSkillGlobalOff(metaData, name);
  const result = (errors, extra = {}, exitCode = chooseExitCode(errors)) => ({
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'global',
      action: 'skill',
      name: name || null,
      // What meta.json says when the command ends.
      off: wasOff,
      workspace,
      library,
      home,
      settled: [],
      linked: [],
      removed: [],
      conflicts: [],
      workspacesCleaned: [],
      ...extra,
      errors,
    },
  });

  if (args.length !== 3 || !isValidSkillName(name) || (mode !== 'on' && mode !== 'off') || (mode === 'on' && modified)) {
    const usage = 'Usage: global skill <skill-name> off|on (off takes --modified trash|keep)';
    return result([makeError('USAGE_ERROR', usage)], {}, EXIT_CODES.USAGE);
  }
  if (!readLibrarySkills(library).has(name)) {
    const missing = makeError('SKILL_NOT_FOUND', `Skill "${name}" is not in the library`, { name });
    return result([missing], {}, EXIT_CODES.NOT_FOUND);
  }

  const off = mode === 'off';
  const settled = [];
  if (off) {
    // Edited copies first: nothing is changed until the user has decided about every one of them.
    // By the physical entry: global folders that are one folder hold one copy.
    const edited = new Map();
    for (const gTarget of ALL_GLOBAL_TARGETS) {
      const info = inspectGlobalLink(home, library, gTarget, name);
      if (info.userModified && !edited.has(physicalEntryPath(info.path))) {
        edited.set(physicalEntryPath(info.path), { gTarget, path: info.path });
      }
    }
    if (edited.size > 0 && !modified) {
      return result(Array.from(edited.values(), (e) => mirrorModifiedError(name, e.path)));
    }
    const errors = [];
    for (const { gTarget, path } of edited.values()) {
      try {
        settled.push(settleModifiedMirror(library, name, path, modified, { target: gTarget.key }));
      } catch (err) {
        errors.push(ioError(`Failed to ${modified} the edited copy at ${path}`, err, { name, path }));
      }
    }
    if (errors.length > 0) {
      syncGlobalSkills(library, home, metaData, { onlyName: name, ensureOnly: true });
      return result(errors, { settled });
    }
  }
  // Folders just kept are the user's own now; reporting them as conflicts would contradict them.
  const kept = new Set(settled.filter((s) => s.action === 'kept').map((s) => physicalEntryPath(s.path)));
  const notKept = (e) => !(e.code === 'LINK_CONFLICT' && kept.has(physicalEntryPath(e.path)));

  const entry = { ...metaData.skills[name] };
  if (off) entry.globalOff = true;
  else delete entry.globalOff;
  const skills = { ...metaData.skills, [name]: entry };
  if (Object.keys(entry).length === 0) delete skills[name];
  const nextData = { ...metaData, version: META_VERSION, skills };
  const metaError = (err) =>
    makeError('IO_ERROR', `Failed to write ${getMetaPath(library)}: ${err.message}`, { path: getMetaPath(library) });
  try {
    writeLibraryMeta(library, nextData);
  } catch (err) {
    // Trashed copies go back: the setting did not change.
    if (settled.length > 0) syncGlobalSkills(library, home, metaData, { onlyName: name, ensureOnly: true });
    return result([metaError(err)], { settled });
  }

  // Turning back on also cleans up this skill's now redundant copies in the workspaces.
  const sync = syncGlobalSkills(library, home, nextData, { onlyName: name, cleanWorkspaces: !off });
  const errors = sync.errors.filter(notKept);
  const done = {
    off,
    settled,
    linked: sync.linked,
    removed: sync.removed,
    conflicts: sync.conflicts.filter((c) => !kept.has(physicalEntryPath(c.path))),
    workspacesCleaned: sync.workspacesCleaned,
  };
  // A copy that could not be removed still reaches the agents: go back to global, so that what the
  // panel shows is what is on disk.
  if (off && errors.some((e) => e.code !== 'LINK_CONFLICT')) {
    try {
      writeLibraryMeta(library, metaData);
    } catch (err) {
      return result([...errors, metaError(err)], done);
    }
    const back = syncGlobalSkills(library, home, metaData, { onlyName: name, ensureOnly: true });
    errors.push(...back.errors.filter(notKept));
    return result(errors, { ...done, off: wasOff });
  }
  return result(errors, done);
}

// ---------------------------------------------------------------------------
// Tags command
// ---------------------------------------------------------------------------

function cmdTags({ workspace, library, home, args }) {
  if (args.length === 0) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name: null,
        tags: [],
        errors: [makeError('USAGE_ERROR', 'tags requires a skill name')],
      },
    };
  }

  const name = args[0];
  const rawTags = args.slice(1);

  if (!isValidSkillName(name)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [
          makeError(
            'INVALID_NAME',
            `Invalid skill name "${name}": must match ${SKILL_NAME_RE} without path separators or "..", and must not be a reserved name (Object.prototype keys such as toString, Windows device names such as CON, or a trailing ".")`,
            { name }
          ),
        ],
      },
    };
  }

  if (!hasValidSkillInLibrary(library, name)) {
    const expectedDir = getExpectedSkillDir(library, name);
    return {
      exitCode: EXIT_CODES.NOT_FOUND,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [
          makeError(
            'SKILL_NOT_FOUND',
            `Skill "${name}" not found in library (expected ${path.join(expectedDir, SKILL_FILENAME)})`,
            { name, path: expectedDir }
          ),
        ],
      },
    };
  }

  const tagRes = validateAndNormalizeTags(rawTags);
  if (!tagRes.ok) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [makeError(tagRes.error.code, tagRes.error.message, { name })],
      },
    };
  }

  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [metaRes.error],
      },
    };
  }

  const nextData = { ...metaRes.data, version: META_VERSION, skills: { ...metaRes.data.skills } };
  const existingSkillMeta =
    nextData.skills[name] && typeof nextData.skills[name] === 'object' && !Array.isArray(nextData.skills[name])
      ? { ...nextData.skills[name] }
      : {};

  if (tagRes.tags.length === 0) {
    delete existingSkillMeta.tags;
    if (Object.keys(existingSkillMeta).length === 0) {
      delete nextData.skills[name];
    } else {
      nextData.skills[name] = { ...existingSkillMeta, tags: [] };
    }
  } else {
    nextData.skills[name] = { ...existingSkillMeta, tags: tagRes.tags };
  }

  try {
    writeLibraryMeta(library, nextData);
  } catch (err) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [makeError('IO_ERROR', `Failed to write ${getMetaPath(library)}: ${err.message}`, { name, path: getMetaPath(library) })],
      },
    };
  }

  const syncRes = syncGlobalSkills(library, home, nextData);
  // The tags are already written: only conflicts about this skill (e.g. it just became global and
  // something else sits at its global path) belong to this command.
  const errors = dropUnrelatedConflicts(syncRes.errors, name);
  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'tags',
      workspace,
      library,
      name,
      tags: tagRes.tags,
      globalSync: {
        globalCategories: syncRes.globalCategories,
        linked: syncRes.linked,
        removed: syncRes.removed,
        conflicts: syncRes.conflicts,
        workspacesCleaned: syncRes.workspacesCleaned,
      },
      errors,
    },
  };
}

// ---------------------------------------------------------------------------
// Remove command
// ---------------------------------------------------------------------------

function cmdRemove({ workspace, library, home, name, dryRun, modified }) {
  if (!name) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name: null,
        dryRun,
        workspaces: [],
        trashedTo: null,
        errors: [makeError('USAGE_ERROR', 'remove requires a skill name')],
      },
    };
  }

  if (!isValidSkillName(name)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: [],
        trashedTo: null,
        errors: [
          makeError(
            'INVALID_NAME',
            `Invalid skill name "${name}": must match ${SKILL_NAME_RE} without path separators or "..", and must not be a reserved name (Object.prototype keys such as toString, Windows device names such as CON, or a trailing ".")`,
            { name }
          ),
        ],
      },
    };
  }

  if (!hasValidSkillInLibrary(library, name)) {
    const expectedDir = getExpectedSkillDir(library, name);
    return {
      exitCode: EXIT_CODES.NOT_FOUND,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: [],
        trashedTo: null,
        errors: [
          makeError(
            'SKILL_NOT_FOUND',
            `Skill "${name}" not found in library (expected ${path.join(expectedDir, SKILL_FILENAME)})`,
            { name, path: expectedDir }
          ),
        ],
      },
    };
  }

  // (v1.0.0 review A#8) Validate meta.json before touching anything: remove later runs
  // global sync from this metadata, and a silent fallback would strip every global link.
  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: [],
        trashedTo: null,
        errors: [metaRes.error],
      },
    };
  }

  // Precheck reads must not prune workspaces.json if removal ends up blocked (v1.0.0 review A#7).
  const regRes = readWorkspaceRegistry(library, { pruneWrite: false });
  if (!regRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: [],
        trashedTo: null,
        errors: [regRes.error],
      },
    };
  }

  // Affected workspaces = registry U current workspace
  const affectedSet = new Set(regRes.workspaces);
  affectedSet.add(canonicalPath(workspace));
  const affectedWorkspaces = Array.from(affectedSet).sort(cmpAscii);

  const wsReports = [];
  const blockingWorkspaces = [];
  const wsPlans = [];
  // Every copy the user edited, in all workspaces and global folders, so that the caller can show
  // them and ask once. With --modified they no longer block: they are trashed or kept instead.
  const modifiedCopies = [];
  const settled = [];

  // (v1.0.0 review A#7) Read-only precheck over every affected workspace before any
  // mutation, so a blocker in one workspace leaves all the others untouched too.
  for (const wsPath of affectedWorkspaces) {
    let wsIsDir = false;
    try {
      wsIsDir = fs.statSync(wsPath).isDirectory();
    } catch {
      wsIsDir = false;
    }
    if (!wsIsDir) {
      wsReports.push({ path: wsPath, present: false, action: 'missing' });
      continue;
    }

    const rec = readRecord(wsPath);
    if (!rec.ok) {
      wsReports.push({ path: wsPath, present: false, action: 'error', errors: [rec.error] });
      blockingWorkspaces.push({ path: wsPath, errors: [rec.error] });
      continue;
    }

    // An alias folder only shows its primary folder's entry, which is handled as itself.
    const targetInfos = TARGETS.map((target) => ({
      target,
      info: inspectLink(wsPath, library, target, name),
    })).filter(({ info }) => !info.alias);
    const inRecord = Object.prototype.hasOwnProperty.call(rec.record.enabled, name);
    const hasOurEntry = targetInfos.some(({ info }) => info.owned || info.userModified);
    const present = inRecord || hasOurEntry;

    if (!present) {
      wsReports.push({ path: wsPath, present: false, action: 'not_present' });
      continue;
    }

    for (const { target, info } of targetInfos) {
      if (info.userModified) {
        modifiedCopies.push({ scope: 'workspace', workspace: wsPath, target: target.dir, path: info.path });
      }
    }
    const modErrors = targetInfos
      .filter(({ info }) => info.userModified && !modified)
      .map(({ info }) =>
        makeError(
          'LINK_CONFLICT',
          `Mirror modified by user at ${info.path} (${info.detail || 'mirror modified by user'})`,
          { name, path: info.path }
        )
      );
    if (modErrors.length > 0) {
      wsReports.push({ path: wsPath, present: true, action: 'error', errors: modErrors });
      blockingWorkspaces.push({ path: wsPath, errors: modErrors });
    } else {
      const report = { path: wsPath, present: true, action: 'would_disable' };
      wsReports.push(report);
      wsPlans.push({ wsPath, rec, inRecord, targetInfos, report });
    }
  }

  // Also precheck our managed global entries for <name> before mutating anything
  const globalTargetInfos = ALL_GLOBAL_TARGETS.map((gTarget) => ({
    gTarget,
    info: inspectGlobalLink(home, library, gTarget, name),
  }));
  const globalBlockingErrors = [];
  const globalRemoved = [];
  for (const { gTarget, info } of globalTargetInfos) {
    // A workspace opened at the home folder was already listed above with the same path.
    // By the physical entry: global folders that are one folder show one copy under several paths.
    if (info.userModified && !modifiedCopies.some((m) => physicalEntryPath(m.path) === physicalEntryPath(info.path))) {
      modifiedCopies.push({ scope: 'global', workspace: null, target: gTarget.key, path: info.path });
    }
  }

  if (blockingWorkspaces.length === 0) {
    // Check if any global mirror is user-modified before removing any global link
    const reported = new Set();
    for (const { info } of globalTargetInfos) {
      if (info.userModified && !modified) {
        // Once per physical copy (see above).
        const key = physicalEntryPath(info.path);
        if (reported.has(key)) continue;
        reported.add(key);
        globalBlockingErrors.push(
          makeError(
            'LINK_CONFLICT',
            dryRun
              ? `Global mirror modified by user at ${info.path} (${info.detail || 'mirror modified by user'})`
              : `Left user-modified global mirror untouched at ${info.path} (${info.detail || 'mirror modified by user'})`,
            { name, path: info.path }
          )
        );
      }
    }
  }

  const blockedResult = () => {
    // The panel shows only this top error, so it has to say which file is in the way.
    const reason = (errs) => {
      const busy = errs.find((e) => e.code === 'FILE_IN_USE');
      return busy ? `: ${busy.message}` : '';
    };
    const errors =
      blockingWorkspaces.length > 0
        ? [
            makeError(
              'REMOVE_BLOCKED',
              `Cannot remove skill "${name}": cleanup blocked in workspace ${blockingWorkspaces[0].path}${reason(blockingWorkspaces[0].errors)}`,
              { name, path: blockingWorkspaces[0].path }
            ),
          ]
        : [
            makeError(
              'REMOVE_BLOCKED',
              `Cannot remove skill "${name}": global cleanup blocked at ${globalBlockingErrors[0].path}${reason(globalBlockingErrors)}`,
              { name, path: globalBlockingErrors[0].path }
            ),
          ];
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: wsReports,
        modified: modifiedCopies,
        settled,
        trashedTo: null,
        errors,
      },
    };
  };

  if (blockingWorkspaces.length > 0 || globalBlockingErrors.length > 0) {
    return blockedResult();
  }

  if (dryRun) {
    return {
      exitCode: EXIT_CODES.OK,
      payload: {
        ok: true,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun: true,
        workspaces: wsReports,
        modified: modifiedCopies,
        trashedTo: null,
        errors: [],
      },
    };
  }

  // Prune stale workspace registry entries only after prechecks pass (v1.0.0 review A#7).
  if (regRes.pruned.length > 0) {
    readWorkspaceRegistry(library, { pruneWrite: true });
  }

  // Real run: perform disable logic in each prechecked workspace
  for (const plan of wsPlans) {
    const { wsPath, rec, inRecord, targetInfos, report } = plan;
    const wsBlockingErrors = [];
    for (const { target, info } of targetInfos) {
      if (info.status === 'missing') continue;

      if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
        try {
          removeManagedEntry(info.path, {
            isMirror: info.mode === 'mirror',
            legacySymlink: Boolean(info.legacySymlink),
          });
        } catch (err) {
          wsBlockingErrors.push(
            ioError(`Failed to remove managed entry ${info.path}`, err, {
              name,
              path: info.path,
            })
          );
        }
        continue;
      }

      if (info.userModified) {
        try {
          settled.push(settleModifiedMirror(library, name, info.path, modified, { workspace: wsPath, target: target.dir }));
        } catch (err) {
          wsBlockingErrors.push(
            ioError(`Failed to ${modified || 'remove'} the edited copy at ${info.path}`, err, { name, path: info.path })
          );
        }
        continue;
      }

      // Conflicts that are NOT ours (unmanaged real dir/file or foreign symlink) do NOT block and are left untouched
    }

    if (rec.exists || inRecord) {
      try {
        const nextEnabled = cloneEnabledMap(rec.record.enabled);
        // Copies that could not be removed stay recorded, so the record matches the disk.
        const left = wsBlockingErrors.length > 0 ? agentsStillLinked(wsPath, library, name, nextEnabled[name] || []) : [];
        if (left.length > 0) nextEnabled[name] = left;
        else delete nextEnabled[name];
        writeRecord(wsPath, nextEnabled);
      } catch (err) {
        wsBlockingErrors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
      }
    }

    try {
      updateGitExclude(wsPath, library);
    } catch (err) {
      wsBlockingErrors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude: ${err.message}`));
    }

    if (wsBlockingErrors.length > 0) {
      report.action = 'error';
      report.errors = wsBlockingErrors;
      blockingWorkspaces.push({ path: wsPath, errors: wsBlockingErrors });
      break;
    }

    report.action = 'disabled';
  }

  if (blockingWorkspaces.length === 0 && globalBlockingErrors.length === 0) {
    for (const { gTarget } of globalTargetInfos) {
      // Inspected again: a workspace opened at the home folder shares these folders.
      const info = inspectGlobalLink(home, library, gTarget, name);
      if (info.status === 'missing') continue;
      if (info.userModified) {
        try {
          if (!modified) throw new Error('it was edited just now');
          settled.push(settleModifiedMirror(library, name, info.path, modified, { target: gTarget.key }));
        } catch (err) {
          globalBlockingErrors.push(
            ioError(`Failed to ${modified || 'remove'} the edited copy at ${info.path}`, err, { name, path: info.path })
          );
        }
        continue;
      }
      if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
        try {
          removeManagedEntry(info.path, {
            isMirror: info.mode === 'mirror',
            legacySymlink: Boolean(info.legacySymlink),
          });
          globalRemoved.push({ name, dir: gTarget.key, mode: info.mode, path: info.path });
        } catch (err) {
          globalBlockingErrors.push(
            ioError(`Failed to remove global managed entry ${info.path}`, err, {
              name,
              path: info.path,
            })
          );
        }
      }
      // Foreign/unmanaged entries in global dirs do NOT block and are left untouched
    }
  }

  if (blockingWorkspaces.length > 0 || globalBlockingErrors.length > 0) {
    return blockedResult();
  }

  // Capture existing metadata before trashing so trash restore can bring back tags & source
  const prevSkillMeta =
    metaRes.data.skills && Object.prototype.hasOwnProperty.call(metaRes.data.skills, name)
      ? metaRes.data.skills[name]
      : null;

  // Move <lib>/skills/<name> to <lib>/.trash/<name>-<YYYYMMDDTHHMMSSZ> (rename; never rm)
  const skillDir = getExpectedSkillDir(library, name);
  let trashedTo = null;
  try {
    const ts = formatTimestamp();
    const alloc = allocateTrashPath(library, name, ts);
    renameDirSync(skillDir, alloc.path);
    trashedTo = canonicalPath(alloc.path);
    writeTrashMetaBestEffort(library, alloc.id, {
      name,
      trashedAt: new Date().toISOString(),
      reason: 'remove',
      meta: prevSkillMeta,
    });
  } catch (err) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun: false,
        workspaces: wsReports,
        trashedTo: null,
        errors: [ioError(`Failed to move "${name}" to trash`, err, { name, path: skillDir })],
      },
    };
  }

  // Delete skill entry from meta.json (preserving other skills, globalCategories, and unknown keys).
  // metaRes was validated before any mutation (v1.0.0 review A#8).
  let latestMetaData = metaRes.data;
  if (metaRes.exists && metaRes.data.skills && Object.prototype.hasOwnProperty.call(metaRes.data.skills, name)) {
    const nextData = { ...metaRes.data, version: META_VERSION, skills: { ...metaRes.data.skills } };
    delete nextData.skills[name];
    try {
      writeLibraryMeta(library, nextData);
      latestMetaData = nextData;
    } catch (err) {
      return {
        exitCode: EXIT_CODES.FAILURE,
        payload: {
          ok: false,
          command: 'remove',
          workspace,
          library,
          name,
          dryRun: false,
          workspaces: wsReports,
          trashedTo,
          errors: [makeError('IO_ERROR', `Skill trashed to ${trashedTo} but failed updating meta.json: ${err.message}`, { name, path: getMetaPath(library) })],
        },
      };
    }
  }

  // Automatically run global sync afterwards
  const syncRes = syncGlobalSkills(library, home, latestMetaData);
  // The skill is already in .trash/: conflicts of unrelated skills must not turn that into a failure.
  const errors = dropUnrelatedConflicts(syncRes.errors, name);
  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'remove',
      workspace,
      library,
      name,
      dryRun: false,
      workspaces: wsReports,
      settled,
      trashedTo,
      globalRemoved,
      globalSync: {
        globalCategories: syncRes.globalCategories,
        linked: syncRes.linked,
        removed: syncRes.removed,
        conflicts: syncRes.conflicts,
        workspacesCleaned: syncRes.workspacesCleaned,
      },
      errors,
    },
  };
}

// ---------------------------------------------------------------------------
// Trash command (list / restore / delete / empty)
// ---------------------------------------------------------------------------

/** A skill's meta entry with the turn-off setting as given. */
function withGlobalOff(entry, off) {
  const { globalOff, ...rest } = entry;
  return off ? { ...rest, globalOff: true } : rest;
}

function cmdTrash({ workspace, library, home, args, replace }) {
  const action = args.length > 0 ? args[0] : 'list';
  const validActions = new Set(['list', 'restore', 'delete', 'empty']);
  if (!validActions.has(action)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        errors: [
          makeError(
            'USAGE_ERROR',
            `Unknown trash subcommand "${action}". Expected one of: list, restore, delete, empty`
          ),
        ],
      },
    };
  }

  if (action !== 'restore' && replace) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        errors: [makeError('USAGE_ERROR', '--replace is only valid with trash restore')],
      },
    };
  }

  if (action === 'list') {
    if (args.length > 1) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'trash',
          action: 'list',
          workspace,
          library,
          items: [],
          errors: [makeError('USAGE_ERROR', 'trash list does not accept extra arguments')],
        },
      };
    }
    const items = readTrashEntries(library);
    return {
      exitCode: EXIT_CODES.OK,
      payload: {
        ok: true,
        command: 'trash',
        action: 'list',
        workspace,
        library,
        items,
        errors: [],
      },
    };
  }

  if (action === 'empty') {
    if (args.length > 1) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'trash',
          action: 'empty',
          workspace,
          library,
          deletedCount: 0,
          deletedIds: [],
          errors: [makeError('USAGE_ERROR', 'trash empty does not accept extra arguments')],
        },
      };
    }
    const trashRoot = getTrashRoot(library);
    const deletedIds = [];
    const errors = [];
    let entries = [];
    try {
      entries = fs.readdirSync(trashRoot, { withFileTypes: true });
    } catch (err) {
      if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) {
        errors.push(makeError('IO_ERROR', `Failed to read trash directory: ${err.message}`, { path: trashRoot }));
      }
    }

    for (const entry of entries) {
      const id = entry.name;
      if (!isValidTrashId(id)) continue;
      const entryDir = path.join(trashRoot, id);
      if (!isValidTrashSkillDir(library, id)) continue;
      try {
        deleteTrashEntry(entryDir);
        removeTrashMetaBestEffort(library, id);
        deletedIds.push(id);
      } catch (err) {
        errors.push(ioError(`Failed to permanently delete "${id}"`, err, { name: id, path: entryDir }));
      }
    }

    // Clean up orphaned metadata sidecars if any remain
    const metaDir = getTrashMetaDir(library);
    try {
      if (fs.existsSync(metaDir)) {
        for (const f of fs.readdirSync(metaDir)) {
          if (!f.endsWith('.json')) continue;
          const id = f.slice(0, -5);
          if (!fs.existsSync(path.join(trashRoot, id))) {
            removeTrashMetaBestEffort(library, id);
          }
        }
      }
    } catch {
      // ignore metadata cleanup errors
    }

    deletedIds.sort(cmpAscii);
    const exitCode = errors.length === 0 ? EXIT_CODES.OK : deletedIds.length > 0 ? EXIT_CODES.PARTIAL : EXIT_CODES.FAILURE;
    return {
      exitCode,
      payload: {
        ok: errors.length === 0,
        command: 'trash',
        action: 'empty',
        workspace,
        library,
        deletedCount: deletedIds.length,
        deletedIds,
        errors,
      },
    };
  }

  // restore or delete requires an exact trash entry id
  if (args.length !== 2) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        id: args[1] || null,
        errors: [makeError('USAGE_ERROR', `trash ${action} requires exactly one trash entry id`)],
      },
    };
  }

  const id = args[1];
  if (!isValidTrashId(id)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        id,
        errors: [
          makeError(
            'INVALID_NAME',
            `Invalid trash id "${id}": must match ${SKILL_NAME_RE} without path separators or ".."`,
            { name: id }
          ),
        ],
      },
    };
  }

  const trashRoot = getTrashRoot(library);
  const entryDir = path.join(trashRoot, id);
  if (!isValidTrashSkillDir(library, id)) {
    return {
      exitCode: EXIT_CODES.NOT_FOUND,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        id,
        errors: [
          makeError('TRASH_NOT_FOUND', `Trash entry "${id}" was not found`, { name: id, path: entryDir }),
        ],
      },
    };
  }

  const sidecar = readTrashMeta(library, id);
  const fallback = parseTrashIdFallback(id);
  const targetName = sidecar && isValidSkillName(sidecar.name) ? sidecar.name : fallback.name;

  if (action === 'delete') {
    try {
      deleteTrashEntry(entryDir);
      removeTrashMetaBestEffort(library, id);
    } catch (err) {
      return {
        exitCode: EXIT_CODES.FAILURE,
        payload: {
          ok: false,
          command: 'trash',
          action: 'delete',
          workspace,
          library,
          id,
          name: isValidSkillName(targetName) ? targetName : null,
          errors: [ioError(`Failed to permanently delete "${id}"`, err, { name: id, path: entryDir })],
        },
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      payload: {
        ok: true,
        command: 'trash',
        action: 'delete',
        workspace,
        library,
        id,
        name: isValidSkillName(targetName) ? targetName : null,
        errors: [],
      },
    };
  }

  // action === 'restore'
  if (!hasSkillFile(entryDir)) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: isValidSkillName(targetName) ? targetName : null,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [
          makeError(
            'TRASH_NO_SKILL_MD',
            `"${id}" has no SKILL.md, so it cannot become a library skill; its files are in ${entryDir}`,
            { name: id, path: entryDir }
          ),
        ],
      },
    };
  }

  if (!isValidSkillName(targetName)) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: null,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [makeError('INVALID_NAME', `Cannot restore trash entry "${id}": invalid target skill name "${targetName}"`, { name: id })],
      },
    };
  }

  // (v1.0.0 review A#8) Validate meta.json before moving anything: restore used to move the
  // entry and delete its sidecar first, then fail and lose the saved tags.
  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: targetName,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [metaRes.error],
      },
    };
  }

  const skillsDir = getLibrarySkillsDir(library);
  const destDir = getExpectedSkillDir(library, targetName);
  const destExists = fs.existsSync(destDir);
  if (destExists && !replace) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: targetName,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [
          makeError(
            'SKILL_EXISTS',
            `Skill "${targetName}" already exists in library (pass --replace to overwrite)`,
            { name: targetName, path: destDir }
          ),
        ],
      },
    };
  }

  let trashedPath = null;
  let replacedTrashId = null;
  try {
    fs.mkdirSync(skillsDir, { recursive: true });
    if (destExists) {
      const ts = formatTimestamp();
      const alloc = allocateTrashPath(library, targetName, ts, entryDir);
      const prevMeta =
        metaRes.data.skills && Object.prototype.hasOwnProperty.call(metaRes.data.skills, targetName)
          ? metaRes.data.skills[targetName]
          : null;
      renameDirSync(destDir, alloc.path);
      trashedPath = canonicalPath(alloc.path);
      replacedTrashId = alloc.id;
      writeTrashMetaBestEffort(library, replacedTrashId, {
        name: targetName,
        trashedAt: new Date().toISOString(),
        reason: 'replace',
        meta: prevMeta,
      });
    }

    try {
      renameDirSync(entryDir, destDir);
    } catch (renameErr) {
      if (trashedPath && !fs.existsSync(destDir)) {
        try {
          renameDirSync(trashedPath, destDir);
          if (replacedTrashId) removeTrashMetaBestEffort(library, replacedTrashId);
        } catch {
          // ignore rollback error
        }
      }
      throw renameErr;
    }
  } catch (err) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: targetName,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [ioError(`Failed to restore "${targetName}"`, err, { name: targetName, path: destDir })],
      },
    };
  }

  removeTrashMetaBestEffort(library, id);

  // Restore saved skill metadata (tags, source, etc.) if present in sidecar
  const errors = [];
  let restoredTags = [];
  const savedMeta =
    sidecar && sidecar.meta && typeof sidecar.meta === 'object' && !Array.isArray(sidecar.meta)
      ? sidecar.meta
      : null;

  // metaRes was validated before the move (v1.0.0 review A#8)
  let latestMetaData = metaRes.data;
  if (savedMeta) {
    const nextData = {
      ...metaRes.data,
      version: META_VERSION,
      skills: {
        ...metaRes.data.skills,
        // Replacing a skill keeps what is chosen for it now; restoring a deleted one, what it had.
        [targetName]: destExists ? withGlobalOff(savedMeta, isSkillGlobalOff(metaRes.data, targetName)) : savedMeta,
      },
    };
    try {
      writeLibraryMeta(library, nextData);
      latestMetaData = nextData;
      restoredTags = getSkillTagsFromMeta(nextData, targetName);
    } catch (err) {
      errors.push(
        makeError('IO_ERROR', `Restored "${targetName}" but failed updating meta.json: ${err.message}`, {
          name: targetName,
          path: getMetaPath(library),
        })
      );
    }
  } else if (destExists) {
    // Legacy trash item without sidecar replaced an existing skill: do not silently carry over
    // the replaced skill's tags/source onto the restored legacy copy (the replaced copy's meta is preserved in its own trash sidecar).
    if (metaRes.data.skills && Object.prototype.hasOwnProperty.call(metaRes.data.skills, targetName)) {
      const nextData = {
        ...metaRes.data,
        version: META_VERSION,
        skills: { ...metaRes.data.skills },
      };
      delete nextData.skills[targetName];
      if (isSkillGlobalOff(metaRes.data, targetName)) nextData.skills[targetName] = { globalOff: true };
      try {
        writeLibraryMeta(library, nextData);
        latestMetaData = nextData;
      } catch (err) {
        errors.push(
          makeError('IO_ERROR', `Restored "${targetName}" but failed clearing replaced metadata: ${err.message}`, {
            name: targetName,
            path: getMetaPath(library),
          })
        );
      }
    }
    restoredTags = [];
  } else {
    restoredTags = getSkillTagsFromMeta(metaRes.data, targetName);
  }

  if (destExists) {
    errors.push(...resyncReplacedSkill(library, home, targetName));
    // A restored version can drop the last explicit target of the replaced
    // version. There is no desired global skill for resync to visit then.
    if (!globalTargetsFor(latestMetaData, targetName).length && globalTargetsFor(metaRes.data, targetName).length) {
      errors.push(...syncGlobalSkills(library, home, latestMetaData, { onlyName: targetName }).errors);
    }
  } else if (globalTargetsFor(latestMetaData, targetName).length) {
    const syncRes = syncGlobalSkills(library, home, latestMetaData);
    // The skill is already restored: ignore conflicts of other, unrelated global skills.
    errors.push(...dropUnrelatedConflicts(syncRes.errors, targetName));
  }

  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'trash',
      action: 'restore',
      workspace,
      library,
      id,
      name: targetName,
      replaced: destExists,
      trashedPath,
      tags: restoredTags,
      errors,
    },
  };
}

// ---------------------------------------------------------------------------
// Resync command (rebuild mirror copies after external library sync)
// ---------------------------------------------------------------------------

function collectUniqueWorkspaces(baseWorkspaces, extraWorkspaces) {
  const result = [];
  for (const ws of [...(baseWorkspaces || []), ...(extraWorkspaces || [])]) {
    if (!ws) continue;
    const canon = canonicalPath(ws);
    if (result.some((existing) => pathsEqual(existing, canon))) continue;
    try {
      if (fs.statSync(canon).isDirectory()) result.push(canon);
    } catch {
      // skip missing/inaccessible workspace
    }
  }
  return result;
}

/**
 * Rebuild mirrors (and optionally missing/broken symlinks) for a single library skill across all
 * registered workspaces and active global targets.
 *
 * Two phases: every location is inspected before any mirror is rebuilt, so all copies are judged
 * against the same state (hard-linked mirrors made by older versions still share their files).
 */
function resyncSkillMirrors(
  library,
  home,
  name,
  { extraWorkspaces = [], onlyStale = false, metaData = null, workspaces = null } = {}
) {
  const errors = [];
  const rebuilt = [];
  const removed = [];

  let resolvedWorkspaces = workspaces;
  if (!resolvedWorkspaces) {
    const reg = readWorkspaceRegistry(library);
    if (reg.ok) {
      resolvedWorkspaces = reg.workspaces;
    } else {
      errors.push(reg.error);
      resolvedWorkspaces = [];
    }
  }
  const allWorkspaces = collectUniqueWorkspaces(resolvedWorkspaces, extraWorkspaces);

  let resolvedMeta = metaData;
  if (!resolvedMeta) {
    const metaRes = readLibraryMeta(library);
    if (metaRes.ok) {
      resolvedMeta = metaRes.data;
    } else {
      errors.push(metaRes.error);
      resolvedMeta = { version: 1, globalCategories: [], skills: {} };
    }
  }

  // Phase 1: inspect every workspace and global target before mutating any mirror.
  const plan = [];

  for (const ws of allWorkspaces) {
    const rec = readRecord(ws);
    if (!rec.ok) {
      errors.push(rec.error);
      continue;
    }
    const agents = rec.record.enabled[name];
    if (!Array.isArray(agents) || agents.length === 0) continue;

    // Through the primary folder of an aliased one, which is where the entry lives.
    for (const dir of dirsForAgentsIn(ws, agents)) {
      const target = getTargetByDir(dir);
      if (!target) continue;
      // A folder shared with a mirror folder holds mirrors (effectiveTargetMode).
      const wsMode = effectiveTargetMode(ws, dir, target.mode);
      if (onlyStale && wsMode !== 'mirror') continue;

      const info = inspectLink(ws, library, target, name);
      if (info.alias || info.status === 'linked') continue;

      if (onlyStale) {
        if (isStaleMirrorInfo(info)) {
          plan.push({
            scope: 'workspace',
            workspace: ws,
            target,
            mode: 'mirror',
            targetDirAbs: path.join(ws, target.dir),
            path: info.path,
            wasMissing: false,
            info,
          });
        } else if (info.status === 'conflict') {
          errors.push(
            makeError(
              'LINK_CONFLICT',
              `Conflict at ${info.path} (${info.detail || info.status}); left untouched`,
              { name, path: info.path }
            )
          );
        }
        continue;
      }

      if (wsMode === 'mirror') {
        if (info.status === 'missing' || (info.status === 'broken' && info.owned && !info.userModified)) {
          plan.push({
            scope: 'workspace',
            workspace: ws,
            target,
            mode: 'mirror',
            targetDirAbs: path.join(ws, target.dir),
            path: info.path,
            wasMissing: info.status === 'missing',
            info,
          });
        } else {
          errors.push(
            makeError(
              'LINK_CONFLICT',
              `Conflict at ${info.path} (${info.detail || info.status}); left untouched`,
              { name, path: info.path }
            )
          );
        }
      } else {
        if (info.status === 'missing' || (info.status === 'broken' && info.owned)) {
          plan.push({
            scope: 'workspace',
            workspace: ws,
            target,
            mode: 'symlink',
            targetDirAbs: path.join(ws, target.dir),
            path: info.path,
            wasMissing: info.status === 'missing',
            info,
          });
        } else {
          errors.push(
            makeError(
              'LINK_CONFLICT',
              `Conflict at ${info.path} (${info.detail || info.status}); left untouched`,
              { name, path: info.path }
            )
          );
        }
      }
    }
  }

  // Second copies (see redundantCopies), removed after the rebuilds.
  const extra = [];
  for (const ws of allWorkspaces) {
    const rec = readRecord(ws);
    if (!rec.ok) continue;
    for (const { dir, info } of redundantCopies(ws, library, name, rec.record.enabled[name] || [])) {
      extra.push({ workspace: ws, dir, info });
    }
  }

  // Global folders that are one physical folder hold one entry: deal with it once.
  const globalSeen = new Set();
  for (const gTarget of globalTargetsFor(resolvedMeta, name)) {
    if (onlyStale && effectiveTargetMode(home, gTarget.relDir, gTarget.mode) !== 'mirror') continue;

    const info = inspectGlobalLink(home, library, gTarget, name);
    if (info.status === 'linked') continue;
    const globalKey = entryPhysicalKey(home, gTarget.relDir, name);
    if (globalSeen.has(globalKey)) continue;
    globalSeen.add(globalKey);

    if (onlyStale) {
      if (isStaleMirrorInfo(info)) {
        plan.push({
          scope: 'global',
          gTarget,
          mode: 'mirror',
          targetDirAbs: path.join(home, gTarget.relDir),
          path: info.path,
          wasMissing: false,
          info,
        });
      } else if (info.status === 'conflict') {
        errors.push(
          makeError(
            'LINK_CONFLICT',
            `Global conflict for "${name}" at ${info.path} (${info.detail || info.status}); left untouched`,
            { name, path: info.path }
          )
        );
      }
      continue;
    }

    if (info.status === 'missing' || (info.status === 'broken' && info.owned && !info.userModified)) {
      plan.push({
        scope: 'global',
        gTarget,
        mode: info.mode,
        targetDirAbs: path.join(home, gTarget.relDir),
        path: info.path,
        wasMissing: info.status === 'missing',
        info,
      });
    } else {
      errors.push(
        makeError(
          'LINK_CONFLICT',
          `Global conflict for "${name}" at ${info.path} (${info.detail || info.status}); left untouched`,
          { name, path: info.path }
        )
      );
    }
  }

  // Phase 2: execute all approved rebuilds after every location has been judged.
  const expectedTarget = canonicalPath(getExpectedSkillDir(library, name));
  const workspacesToExclude = new Set();

  for (const item of plan) {
    try {
      if (item.mode === 'mirror') {
        const synced = buildAndInstallMirror(item.targetDirAbs, name, expectedTarget);
        rebuilt.push({
          scope: item.scope,
          ...(item.workspace ? { workspace: item.workspace } : {}),
          target: item.scope === 'global' ? item.gTarget.key : item.target.dir,
          mode: 'mirror',
          hardlinked: synced.hardlinked,
          path: synced.path,
        });
      } else {
        if (item.info.status === 'broken') {
          unlinkSyncSafe(item.path);
        }
        fs.mkdirSync(item.targetDirAbs, { recursive: true });
        fs.symlinkSync(expectedTarget, item.path, 'dir');
        rebuilt.push({
          scope: item.scope,
          ...(item.workspace ? { workspace: item.workspace } : {}),
          target: item.scope === 'global' ? item.gTarget.key : item.target.dir,
          mode: 'symlink',
          path: item.path,
        });
      }
      if (item.scope === 'workspace' && item.wasMissing) {
        workspacesToExclude.add(item.workspace);
      }
    } catch (err) {
      errors.push(
        ioError(`Failed to sync ${item.mode} for "${name}" at ${item.path}`, err, { name, path: item.path })
      );
    }
  }

  for (const { workspace, dir, info } of extra) {
    // Listed before the rebuilds: one that failed leaves this copy as the only readable one.
    if (inspectLink(workspace, library, '.agents/skills', name).status !== 'linked') continue;
    try {
      removeManagedEntry(info.path, { isMirror: true, legacySymlink: Boolean(info.legacySymlink) });
      removed.push({ workspace, target: dir, mode: info.mode, path: info.path });
      workspacesToExclude.add(workspace);
    } catch (err) {
      errors.push(ioError(`Failed to remove the second copy of "${name}" at ${info.path}`, err, { name, path: info.path }));
    }
  }

  for (const ws of workspacesToExclude) {
    try {
      updateGitExclude(ws, library);
    } catch {
      // best-effort git exclude refresh
    }
  }

  return { rebuilt, removed, errors };
}

/**
 * Find library skills that have at least one stale mirror across registered workspaces,
 * optional extra workspaces, or active global targets.
 */
function findStaleMirrorSkills({
  library,
  home,
  libSkills,
  metaData,
  extraWorkspaces = [],
  workspaces = null,
}) {
  const stale = new Set();

  let resolvedWorkspaces = workspaces;
  if (!resolvedWorkspaces) {
    const reg = readWorkspaceRegistry(library, { pruneWrite: false });
    resolvedWorkspaces = reg.ok ? reg.workspaces : [];
  }
  const allWorkspaces = collectUniqueWorkspaces(resolvedWorkspaces, extraWorkspaces);

  for (const ws of allWorkspaces) {
    const rec = readRecord(ws);
    if (!rec.ok) continue;
    for (const [name, agents] of Object.entries(rec.record.enabled)) {
      if (!libSkills.has(name) || stale.has(name)) continue;
      if (redundantCopies(ws, library, name, agents).length > 0) {
        stale.add(name);
        continue;
      }
      for (const dir of dirsForAgentsIn(ws, agents)) {
        const target = getTargetByDir(dir);
        if (!target || effectiveTargetMode(ws, dir, target.mode) !== 'mirror') continue;
        const info = inspectLink(ws, library, target, name);
        if (isStaleMirrorInfo(info)) {
          stale.add(name);
          break;
        }
      }
    }
  }

  for (const name of libSkills.keys()) {
    if (stale.has(name)) continue;
    for (const gTarget of globalTargetsFor(metaData, name)) {
      if (effectiveTargetMode(home, gTarget.relDir, gTarget.mode) !== 'mirror') continue;
      const gInfo = inspectGlobalLink(home, library, gTarget, name);
      if (isStaleMirrorInfo(gInfo)) {
        stale.add(name);
        break;
      }
    }
  }

  return Array.from(stale).sort(cmpAscii);
}

function cmdResync({ workspace, library, home, names, stale = false }) {
  const libSkills = readLibrarySkills(library);
  const explicitNames = names && names.length > 0 ? [...new Set(names)] : null;
  if (explicitNames) {
    const invalid = explicitNames.filter((n) => !isValidSkillName(n));
    if (invalid.length > 0) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'resync',
          workspace,
          library,
          ...(stale ? { stale: true } : {}),
          synced: [],
          errors: invalid.map((n) => makeError('INVALID_NAME', `Invalid skill name "${n}"`, { name: n })),
        },
      };
    }
  }

  const extraWorkspaces = [];
  if (workspace) {
    const wsRec = readRecord(workspace);
    if (wsRec.ok && wsRec.exists) extraWorkspaces.push(workspace);
  }

  const reg = readWorkspaceRegistry(library);
  const errors = [];
  const workspaces = reg.ok ? reg.workspaces : [];
  if (!reg.ok) errors.push(reg.error);

  const metaRes = readLibraryMeta(library);
  const metaData = metaRes.ok ? metaRes.data : { version: 1, globalCategories: [], skills: {} };
  if (!metaRes.ok) errors.push(metaRes.error);

  const targets = explicitNames
    ? explicitNames
    : stale
      ? findStaleMirrorSkills({ library, home, libSkills, metaData, extraWorkspaces, workspaces })
      : Array.from(libSkills.keys()).sort(cmpAscii);

  const synced = [];
  for (const name of targets) {
    if (!libSkills.has(name)) {
      errors.push(makeError('SKILL_NOT_FOUND', `Skill "${name}" not found in library`, { name }));
      continue;
    }
    const res = resyncSkillMirrors(library, home, name, {
      extraWorkspaces,
      onlyStale: stale,
      metaData,
      workspaces,
    });
    errors.push(...res.errors);
    if (!stale || res.rebuilt.length > 0 || res.removed.length > 0) {
      synced.push(name);
    }
  }

  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'resync',
      workspace,
      library,
      ...(stale ? { stale: true } : {}),
      synced,
      errors,
    },
  };
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    command: null,
    positionals: [],
    workspace: null,
    library: null,
    json: false,
    frame: null,
    gzip: false,
    name: undefined,
    agents: undefined,
    from: undefined,
    modified: undefined,
    replace: false,
    fix: false,
    dryRun: false,
    stale: false,
    help: false,
    version: false,
    parseErrors: [],
  };

  let stopFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (stopFlags) {
      if (opts.command === null) opts.command = arg;
      else opts.positionals.push(arg);
      continue;
    }

    if (arg === '--') {
      stopFlags = true;
      continue;
    }

    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      opts.version = true;
      continue;
    }
    if (arg === '--json') {
      opts.json = true;
      continue;
    }
    if (arg === '--gzip') {
      opts.gzip = true;
      continue;
    }
    if (arg === '--replace') {
      opts.replace = true;
      continue;
    }
    if (arg === '--fix') {
      opts.fix = true;
      continue;
    }
    if (arg === '--dry-run') {
      opts.dryRun = true;
      continue;
    }
    if (arg === '--stale') {
      opts.stale = true;
      continue;
    }

    const readValue = (flagName) => {
      if (arg.startsWith(`${flagName}=`)) {
        return arg.slice(flagName.length + 1);
      }
      if (i + 1 >= argv.length) {
        opts.parseErrors.push(makeError('USAGE_ERROR', `Flag ${flagName} requires a value`));
        return null;
      }
      i++;
      return argv[i];
    };

    if (arg === '--workspace' || arg.startsWith('--workspace=')) {
      opts.workspace = readValue('--workspace');
      continue;
    }
    if (arg === '--library' || arg.startsWith('--library=')) {
      opts.library = readValue('--library');
      continue;
    }
    if (arg === '--frame' || arg.startsWith('--frame=')) {
      const nonce = readValue('--frame');
      if (nonce !== null) {
        if (!NONCE_RE.test(nonce)) {
          opts.parseErrors.push(
            makeError('USAGE_ERROR', `Invalid --frame nonce "${nonce}": must match ${NONCE_RE}`)
          );
        } else {
          opts.frame = nonce;
        }
      }
      continue;
    }
    if (arg === '--name' || arg.startsWith('--name=')) {
      opts.name = readValue('--name');
      continue;
    }
    if (arg === '--agents' || arg.startsWith('--agents=')) {
      opts.agents = readValue('--agents');
      continue;
    }
    if (arg === '--from' || arg.startsWith('--from=')) {
      opts.from = readValue('--from');
      continue;
    }

    if (arg === '--modified' || arg.startsWith('--modified=')) {
      const choice = readValue('--modified');
      if (choice !== null && !MODIFIED_CHOICES.includes(choice)) {
        opts.parseErrors.push(makeError('USAGE_ERROR', `Invalid --modified value "${choice}": expected trash, keep or restore`));
      }
      opts.modified = choice;
      continue;
    }

    if (arg.startsWith('-')) {
      opts.parseErrors.push(makeError('UNKNOWN_FLAG', `Unknown flag: ${arg}`));
      continue;
    }

    if (opts.command === null) {
      opts.command = arg;
    } else {
      opts.positionals.push(arg);
    }
  }

  if (opts.json && opts.frame !== null) {
    opts.parseErrors.push(makeError('CONFLICTING_FLAGS', 'Cannot combine --json and --frame'));
  }

  return opts;
}

// ---------------------------------------------------------------------------
// Output formatting (human / --json / --frame)
// ---------------------------------------------------------------------------

function formatUsageText() {
  const targetList = TARGETS.map((t) => `${t.dir} [${t.mode}] (${t.agents.join(', ')})`).join(', ');
  const globalList = GLOBAL_TARGETS.map((t) => `${t.key} [${t.mode}] (${t.agents.join(', ')})`).join(', ');
  return [
    `orca-skill ${CLI_VERSION} — manage workspace & global skill links/mirrors across AI agents`,
    '',
    'Usage:',
    '  orca-skill [global-options] <command> [args]',
    '',
    'Commands:',
    '  list                                          List library skills, workspace & global status',
    '  discover                                      Show local skills and source revisions',
    '  import-local -- <choice-json...>              Adopt selected local skills',
    '  ignore-local -- <choice-json...>              Ignore or unignore selected local skills',
    '  clear-global -- <choice-json...>              Remove imported global targets',
    '  enable <name...> [--agents <a,b,...>]         Enable skill(s) for exact agent set (default: all)',
    '  disable <name...> [--modified trash|keep]     Disable skill(s) in the workspace',
    '  global                                        Show global categories and global skill links',
    '  global set <category> on|off                  Toggle a global category and sync',
    '  global sync                                   Reconcile global dirs and clean workspaces',
    '  global resolve <name> --modified trash|keep   Settle edited global copies of a skill',
    '  global skill <name> off|on                    Turn one skill of a global category off, or back on',
    '  import <path> [--name <n>] [--replace]        Import a skill folder into the library',
    '  install <github-url>                          Download a GitHub repo/folder and list the skills in it',
    '  install --from <token> [--replace] -- <name...>  Install skills listed by the previous step',
    '  doctor [--fix [--modified trash|keep]]        Check (and optionally fix) workspace & global links',
    '  tags <name> [--] [tag...]                     Set (or clear) tags for a library skill (auto-syncs global)',
    '  remove <name> [--dry-run] [--modified trash|keep]  Disable across workspaces & global dirs and trash skill',
    '  trash [list]                                  List skills currently in the library recycle bin',
    '  trash restore [--replace] <id>                Restore a skill (and its tags) from the recycle bin',
    '  trash delete <id>                             Permanently delete a skill from the recycle bin',
    '  trash empty                                   Permanently delete all skills from the recycle bin',
    '  resync [--stale] [name...]                    Rebuild mirrors in registered workspaces & global dirs',
    '',
    'Global options:',
    '  --workspace <path>                            Target workspace directory (default: cwd)',
    '  --library <path>                              Override ORCA_SKILL_LIBRARY (~/.orca-skill-library)',
    '  --modified trash|keep                         For copies you edited: move to the trash, or leave them',
    '                                                to the project (enable, disable, remove, doctor --fix)',
    '  --json                                        Output single JSON document on stdout',
    '  --frame <nonce>                               Output base64-framed JSON (<=64 char lines)',
    '  --gzip                                        With --frame: gzip the JSON before base64 (about 6x fewer lines)',
    '  -h, --help                                    Show this help message',
    '  -v, --version                                 Show version',
    '',
    `Agents:         ${ALL_AGENT_IDS.join(', ')}`,
    `Project dirs:   ${targetList}`,
    `Global dirs:    ${globalList}`,
    'Exit codes: 0 ok, 1 usage error, 2 partial/conflicts, 3 not found, 4 other failure',
  ].join('\n');
}

function formatHuman(payload) {
  const lines = [];
  const cmd = payload.command;

  if (cmd === 'discover') {
    for (const row of payload.skills || []) {
      lines.push(`${row.name} ${row.revision} ${row.blocked || (row.ignored ? 'ignored' : '')}`);
      for (const source of row.sources) lines.push('  ' + source.path);
    }
  } else if (LOCAL_COMMANDS.includes(cmd)) {
    for (const r of payload.results || []) lines.push(`${r.name}: ${r.ok ? 'ok' : 'failed'}`);
  } else if (cmd === 'list') {
    lines.push(`Workspace: ${payload.workspace}`);
    lines.push(`Library:   ${payload.library}`);
    if (payload.globalCategories && payload.globalCategories.length > 0) {
      lines.push(`Global:    ${payload.globalCategories.join(', ')}`);
    }
    if (payload.skills.length === 0) {
      lines.push('No skills in library.');
    } else {
      for (const s of payload.skills) {
        const mark = s.global || s.globalTargets?.length ? '[glb]' : s.enabled ? '[on] ' : '[off]';
        const linkSummary = TARGETS.map((t) => `${t.id}:${s.links[t.dir].status}`).join(' ');
        const tagSummary = s.tags && s.tags.length > 0 ? ` [${s.tags.join(', ')}]` : '';
        const desc = s.description ? ` — ${s.description}` : '';
        lines.push(`${mark} ${s.name} (${linkSummary})${tagSummary}${desc}`);
      }
    }
    if (payload.missingFromLibrary && payload.missingFromLibrary.length > 0) {
      lines.push('');
      lines.push('Enabled in record but missing from library:');
      for (const m of payload.missingFromLibrary) {
        const linkSummary = TARGETS.map((t) => `${t.id}:${m.links[t.dir].status}`).join(' ');
        lines.push(`  ! ${m.name} (${linkSummary})`);
      }
    }
  } else if (cmd === 'enable' || cmd === 'disable') {
    for (const r of payload.results || []) {
      const linkSummary = TARGETS.map((t) => {
        const l = r.links[t.dir];
        return l ? `${t.id}:${l.action || l.status}` : `${t.id}:-`;
      }).join(' ');
      const state = r.ok ? 'ok' : 'partial/error';
      lines.push(`${cmd} ${r.name}: ${state} (${linkSummary})`);
    }
  } else if (cmd === 'global') {
    const cats = payload.globalCategories && payload.globalCategories.length > 0
      ? payload.globalCategories.join(', ')
      : '(none)';
    if (payload.action === 'status') {
      lines.push(`Global categories: ${cats}`);
      if (!payload.skills || payload.skills.length === 0) {
        lines.push('No global skills.');
      } else {
        for (const s of payload.skills) {
          const linkSummary = ALL_GLOBAL_TARGETS.filter((t) => s.links[t.key]).map((t) => `${t.id}:${s.links[t.key].status}`).join(' ');
          const tagSummary = s.tags && s.tags.length > 0 ? ` [${s.tags.join(', ')}]` : '';
          lines.push(`  * ${s.name} (${linkSummary})${tagSummary}`);
        }
      }
      if (payload.conflicts && payload.conflicts.length > 0) {
        lines.push(`Conflicts (${payload.conflicts.length}):`);
        for (const c of payload.conflicts) {
          lines.push(`  - ${c.name} at ${c.dir} (${c.detail || 'conflict'})`);
        }
      }
    } else if (payload.action === 'resolve') {
      for (const s of payload.settled || []) lines.push(`${s.action}: ${s.path}`);
    } else {
      for (const s of payload.settled || []) lines.push(`${s.action}: ${s.path}`);
      const header =
        payload.action === 'set' && payload.category !== undefined
          ? `global set "${payload.category}" ${payload.enabled ? 'on' : 'off'}`
          : payload.action === 'skill'
            ? `global skill "${payload.name}" ${payload.off ? 'off' : 'on'}`
            : 'global sync';
      lines.push(
        `${header}: categories=[${cats}] linked=${(payload.linked || []).length} removed=${(payload.removed || []).length} conflicts=${(payload.conflicts || []).length} workspacesCleaned=${(payload.workspacesCleaned || []).length}`
      );
    }
  } else if (cmd === 'import') {
    if (payload.ok) {
      const replacedMsg = payload.replaced ? ` (previous copy moved to ${payload.trashedPath})` : '';
      lines.push(
        `Imported "${payload.name}" -> ${payload.destination} (${payload.fileCount} files, ${payload.totalBytes} bytes)${replacedMsg}`
      );
    }
  } else if (cmd === 'install') {
    if (payload.phase === 'scan' && payload.ok) {
      const src = payload.source;
      lines.push(`Source: ${src.url} @ ${String(src.commit).slice(0, 12)}`);
      if (payload.candidates.length === 0) {
        lines.push('No SKILL.md found.');
      } else {
        for (const c of payload.candidates) {
          const flag = c.problem ? ` [${c.problem.code}]` : c.exists ? ' [exists]' : '';
          lines.push(`  - ${c.name}${flag}  ${c.path || '.'}  (${c.fileCount} files)`);
        }
        lines.push(`Install with: orca-skill install --from ${payload.token} -- <name...>`);
      }
    } else if (payload.phase === 'install') {
      for (const item of payload.installed || []) {
        lines.push(`Installed "${item.name}"${item.replaced ? ' (replaced; previous copy in .trash)' : ''}`);
      }
    }
  } else if (cmd === 'doctor') {
    if (payload.fixed && payload.fixed.length > 0) {
      lines.push(`Fixed (${payload.fixed.length}):`);
      for (const f of payload.fixed) {
        lines.push(`  - ${f.action}: ${f.path}`);
      }
    }
    if (payload.issues && payload.issues.length > 0) {
      lines.push(`Issues (${payload.issues.length}):`);
      for (const iss of payload.issues) {
        lines.push(`  - [${iss.type}] ${iss.message}`);
      }
    } else if (payload.ok) {
      lines.push('Doctor: all checks passed.');
    }
  } else if (cmd === 'tags') {
    if (payload.ok) {
      const tagStr = payload.tags && payload.tags.length > 0 ? payload.tags.join(', ') : '(none)';
      lines.push(`tags ${payload.name}: ${tagStr}`);
    }
  } else if (cmd === 'remove') {
    if (payload.dryRun && payload.ok) {
      const presentWs = (payload.workspaces || []).filter((w) => w.present);
      lines.push(`remove ${payload.name} (dry-run): would disable in ${presentWs.length} workspace(s)`);
      for (const w of payload.workspaces || []) {
        lines.push(`  - [${w.action}] ${w.path}`);
      }
    } else if (!payload.dryRun && payload.ok) {
      const disabledCount = (payload.workspaces || []).filter((w) => w.action === 'disabled').length;
      lines.push(`Removed "${payload.name}" -> ${payload.trashedTo} (disabled in ${disabledCount} workspace(s))`);
    } else if (payload.workspaces && payload.workspaces.length > 0) {
      for (const w of payload.workspaces) {
        lines.push(`  - [${w.action}] ${w.path}`);
      }
      for (const m of payload.modified || []) lines.push(`  edited copy: ${m.path}`);
      if ((payload.modified || []).length > 0) {
        lines.push(`Decide with: orca-skill remove ${payload.name} --modified trash|keep`);
      }
    }
  } else if (cmd === 'trash') {
    if (payload.action === 'list') {
      if (!payload.items || payload.items.length === 0) {
        lines.push('Trash is empty.');
      } else {
        lines.push(`Trash (${payload.items.length}):`);
        for (const item of payload.items) {
          const tagSummary = item.tags && item.tags.length > 0 ? ` [${item.tags.join(', ')}]` : '';
          const conflictMark = item.existsInLibrary ? ' [exists in library]' : '';
          lines.push(`  - ${item.id} (${item.name}, ${item.trashedAt})${tagSummary}${conflictMark}`);
        }
      }
    } else if (payload.action === 'restore' && payload.ok) {
      const rep = payload.replaced ? ' (replaced existing copy; previous copy moved to trash)' : '';
      lines.push(`Restored "${payload.name}" from ${payload.id}${rep}`);
    } else if (payload.action === 'delete' && payload.ok) {
      lines.push(`Permanently deleted "${payload.id}" from trash.`);
    } else if (payload.action === 'empty' && payload.ok) {
      lines.push(`Emptied trash (${payload.deletedCount} item(s) permanently deleted).`);
    }
  } else if (cmd === 'resync') {
    lines.push(`Resynced ${(payload.synced || []).length} skill(s).`);
  }

  if (payload.errors && payload.errors.length > 0) {
    // Avoid duplicating doctor issues already printed above
    if (cmd !== 'doctor') {
      for (const err of payload.errors) {
        lines.push(`Error [${err.code}]: ${err.message}`);
      }
    }
  }

  return lines.join('\n');
}

export function encodeFramedOutput(payload, nonce, exitCode, gzip = false) {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  // A gzipped body starts with 1f 8b, which plain JSON never does, so readers can tell them apart.
  const b64 = (gzip ? zlib.gzipSync(json, { level: 9 }) : json).toString('base64');
  const chunks = b64.match(/.{1,64}/g) || [];
  return [`ORCA-SKILL-BEGIN ${nonce}`, ...chunks, `ORCA-SKILL-END ${nonce} ${exitCode}`].join('\n') + '\n';
}

// While `runCliCaptured` runs, output goes to a buffer instead of the process streams.
let outputSink = null;

function writeStdout(text) {
  if (outputSink) outputSink.stdout += text;
  else process.stdout.write(text);
}

function writeStderr(text) {
  if (outputSink) outputSink.stderr += text;
  else process.stderr.write(text);
}

/**
 * Runs the CLI inside the calling process and returns what it would have printed. The Loadout
 * worker uses it for quick commands, so a refresh costs no new Node process (slow on Windows).
 */
export function runCliCaptured(argv) {
  const outer = outputSink;
  outputSink = { stdout: '', stderr: '' };
  try {
    const exitCode = runCli(argv);
    return { exitCode, stdout: outputSink.stdout, stderr: outputSink.stderr };
  } finally {
    outputSink = outer;
  }
}

function emitOutput(opts, payload, exitCode) {
  if (opts.frame !== null) {
    // Single write to stdout; nothing on stderr so PTY stream stays intact
    writeStdout(encodeFramedOutput(payload, opts.frame, exitCode, opts.gzip));
    return;
  }
  if (opts.json) {
    writeStdout(JSON.stringify(payload, null, 2) + '\n');
    return;
  }
  const text = formatHuman(payload);
  if (text.length > 0) {
    if (exitCode === EXIT_CODES.OK || exitCode === EXIT_CODES.PARTIAL) {
      writeStdout(text + '\n');
    } else {
      writeStderr(text + '\n');
    }
  }
}

// ---------------------------------------------------------------------------
// Main CLI entrypoint
// ---------------------------------------------------------------------------

export function runCli(argv) {
  const opts = parseArgs(argv);
  const library = resolveLibraryRoot(opts.library);
  const home = resolveHomeDir();

  if (opts.help && opts.frame === null && !opts.json) {
    writeStdout(formatUsageText() + '\n');
    return EXIT_CODES.OK;
  }
  if (opts.version && opts.frame === null && !opts.json) {
    writeStdout(`${CLI_VERSION}\n`);
    return EXIT_CODES.OK;
  }

  const fallbackWorkspace = opts.workspace ? path.resolve(expandHome(opts.workspace)) : process.cwd();

  if (opts.parseErrors.length > 0) {
    const payload = {
      ok: false,
      command: opts.command || null,
      workspace: fallbackWorkspace,
      library,
      errors: opts.parseErrors,
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  if (!opts.command) {
    if (!opts.json && opts.frame === null) {
      writeStdout(formatUsageText() + '\n');
      return EXIT_CODES.USAGE;
    }
    const payload = {
      ok: false,
      command: null,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', 'Missing command. Expected one of: list, enable, disable, global, import, install, doctor, tags, remove, trash, resync, discover, import-local, ignore-local, clear-global')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  const validCommands = new Set([...LOCAL_COMMANDS, 'list', 'enable', 'disable', 'global', 'import', 'install', 'doctor', 'tags', 'remove', 'trash', 'resync']);
  if (!validCommands.has(opts.command)) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [
        makeError(
          'UNKNOWN_COMMAND',
          `Unknown command "${opts.command}". Expected one of: list, enable, disable, global, import, install, doctor, tags, remove, trash, resync, discover, import-local, ignore-local, clear-global`
        ),
      ],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  // Validate command-specific flags
  if (
    (opts.command !== 'import' && opts.name !== undefined) ||
    (opts.command !== 'import' && opts.command !== 'install' && opts.command !== 'trash' && opts.replace)
  ) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--name is only valid with import; --replace only with import, install, and trash restore')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'install' && opts.from !== undefined) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--from is only valid with the install command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command === 'install' && opts.from === undefined && (opts.positionals.length !== 1 || opts.replace)) {
    const payload = {
      ok: false,
      command: 'install',
      workspace: fallbackWorkspace,
      library,
      errors: [
        makeError(
          'USAGE_ERROR',
          'install takes one GitHub link; to install from a download use install --from <token> [--replace] -- <name...>'
        ),
      ],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'enable' && opts.agents !== undefined) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--agents is only valid with the enable command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  const takesModified =
    opts.command === 'enable' ||
    opts.command === 'disable' ||
    opts.command === 'remove' ||
    (opts.command === 'doctor' && opts.fix) ||
    (opts.command === 'global' && ['resolve', 'skill'].includes(opts.positionals[0]));
  if (!takesModified && opts.modified !== undefined) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--modified is only valid with enable, disable, remove, doctor --fix, global resolve and global skill')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  const takesRestore =
    (opts.command === 'enable' && opts.agents === undefined) ||
    (opts.command === 'global' && opts.positionals[0] === 'resolve');
  if (opts.modified === 'restore' && !takesRestore) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--modified restore is only valid with enable (without --agents) and global resolve')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'doctor' && opts.fix) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--fix is only valid with the doctor command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'remove' && opts.dryRun) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--dry-run is only valid with the remove command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'resync' && opts.stale) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--stale is only valid with the resync command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if ((opts.command === 'list' || opts.command === 'doctor') && opts.positionals.length > 0) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', `${opts.command} does not accept positional arguments`)],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command === 'import' && opts.positionals.length > 1) {
    const payload = {
      ok: false,
      command: 'import',
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', 'import accepts exactly one source path')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command === 'remove' && opts.positionals.length > 1) {
    const payload = {
      ok: false,
      command: 'remove',
      workspace: fallbackWorkspace,
      library,
      name: opts.positionals[0] || null,
      dryRun: opts.dryRun,
      workspaces: [],
      trashedTo: null,
      errors: [makeError('USAGE_ERROR', 'remove accepts exactly one skill name')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  // Resolve workspace (required for workspace commands; best-effort for import/tags/global/trash)
  let workspace;
  if (
    (opts.command === 'import' ||
      opts.command === 'install' ||
      opts.command === 'tags' ||
      opts.command === 'global' ||
      opts.command === 'trash' ||
      opts.command === 'resync') &&
    !opts.workspace
  ) {
    workspace = canonicalPath(process.cwd());
  } else {
    const wsRes = resolveWorkspaceDir(opts.workspace);
    if (!wsRes.ok) {
      const payload = {
        ok: false,
        command: opts.command,
        workspace: fallbackWorkspace,
        library,
        errors: [wsRes.error],
      };
      emitOutput(opts, payload, wsRes.exitCode);
      return wsRes.exitCode;
    }
    workspace = wsRes.workspace;
  }

  // Everything that changes shared files runs under the library lock (lock.mjs). Read-only commands
  // and downloads do not, so they never wait for one.
  const [sub] = opts.positionals;
  const changes =
    ['enable', 'disable', 'tags', 'import', 'resync', 'import-local', 'ignore-local', 'clear-global'].includes(opts.command) ||
    (opts.command === 'install' && opts.from !== undefined) ||
    (opts.command === 'doctor' && opts.fix) ||
    (opts.command === 'remove' && !opts.dryRun) ||
    (opts.command === 'global' && sub !== undefined) ||
    (opts.command === 'trash' && sub !== undefined && sub !== 'list');

  let result;
  let locked = false;
  let createdLibrary = false;
  try {
    if (changes) {
      // The first import creates the library; the lock file has to live in it from the start.
      if (['import', 'install', 'import-local'].includes(opts.command)) {
        createdLibrary = fs.mkdirSync(library, { recursive: true }) !== undefined;
      }
      locked = acquireLibraryLock(library);
      if (locked) sweepLeftovers({ library, home, workspace });
    }
    if (changes && !locked) {
      result = lockTimeoutResult({ command: opts.command, workspace, library });
    } else if (LOCAL_COMMANDS.includes(opts.command)) {
      result = cmdLocal({ workspace, library, home }, opts.command, opts.positionals);
    } else if (opts.command === 'list') {
      result = withCanonicalCache(() => cmdList({ workspace, library, home }));
    } else if (opts.command === 'enable') {
      result = cmdEnable({ workspace, library, names: opts.positionals, agents: opts.agents, modified: opts.modified });
    } else if (opts.command === 'disable') {
      result = cmdDisable({ workspace, library, names: opts.positionals, modified: opts.modified });
    } else if (opts.command === 'global') {
      result = cmdGlobal({ workspace, library, home, args: opts.positionals, modified: opts.modified });
    } else if (opts.command === 'import') {
      result = cmdImport({
        workspace,
        library,
        home,
        sourcePath: opts.positionals[0],
        explicitName: opts.name,
        replace: opts.replace,
      });
    } else if (opts.command === 'install') {
      result =
        opts.from !== undefined
          ? cmdInstallFrom({ workspace, library, home, token: opts.from, names: opts.positionals, replace: opts.replace })
          : cmdInstallScan({ workspace, library, url: opts.positionals[0] });
    } else if (opts.command === 'doctor') {
      result = cmdDoctor({ workspace, library, home, fix: opts.fix, modified: opts.modified });
    } else if (opts.command === 'tags') {
      result = cmdTags({ workspace, library, home, args: opts.positionals });
    } else if (opts.command === 'remove') {
      result = cmdRemove({
        workspace,
        library,
        home,
        name: opts.positionals[0],
        dryRun: opts.dryRun,
        modified: opts.modified,
      });
    } else if (opts.command === 'trash') {
      result = cmdTrash({
        workspace,
        library,
        home,
        args: opts.positionals,
        replace: opts.replace,
      });
    } else if (opts.command === 'resync') {
      result = cmdResync({
        workspace,
        library,
        home,
        names: opts.positionals,
        stale: opts.stale,
      });
    }
  } catch (err) {
    result = {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: opts.command,
        workspace,
        library,
        errors: [makeError('INTERNAL_ERROR', err && err.message ? err.message : String(err))],
      },
    };
  } finally {
    if (locked) releaseLibraryLock();
    if (createdLibrary) {
      try {
        // The command was refused: do not leave an empty library behind (fails when it has content).
        fs.rmdirSync(library);
      } catch {
        // in use now
      }
    }
  }

  emitOutput(opts, result.payload, result.exitCode);
  return result.exitCode;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return pathsEqual(realpathSyncNative(process.argv[1]), realpathSyncNative(fileURLToPath(import.meta.url)));
  } catch {
    return false;
  }
})();

if (isMain) {
  process.exitCode = runCli(process.argv.slice(2));
}
