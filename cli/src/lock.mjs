import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EXIT_CODES, IS_WINDOWS, LOCK_FILENAME } from './constants.mjs';
import { canonicalPath, makeError, sleepSyncMs, unlinkSyncSafe } from './fs-utils.mjs';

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

export function lockTimeoutResult(base) {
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
