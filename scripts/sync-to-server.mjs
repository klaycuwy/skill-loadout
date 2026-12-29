#!/usr/bin/env node
/**
 * Push skills/ and meta.json from the local machine's ~/.orca-skill-library
 * (Windows, macOS, or Linux) to a remote Linux server's ~/.orca-skill-library.
 *
 * Uses local `tar` + `scp` (to remote $HOME) + remote `ssh node` merge so interactive SSH auth
 * works cleanly on Windows PowerShell 5.1+ without binary pipe corruption, never overwrites
 * the server's `workspaces.json`, `bin/`, or existing `.trash/`, ignores `__pycache__` and
 * pure CRLF/LF differences, moves replaced/pruned skills into server `.trash/`, and resyncs
 * mirror directories via `orca-skill resync`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Reserved names, same rule as isReservedSkillName in cli/orca-skill.mjs: Object.prototype members,
// Windows device names and a trailing dot are refused so they are never synced into a library.
const OBJECT_PROTOTYPE_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype));
const WINDOWS_DEVICE_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function isReservedSkillName(name) {
  if (OBJECT_PROTOTYPE_KEYS.has(name)) return true;
  if (name.endsWith('.')) return true;
  return WINDOWS_DEVICE_NAME_RE.test(name.split('.')[0]);
}

function isValidSkillName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 255 &&
    !name.includes('..') &&
    SKILL_NAME_RE.test(name) &&
    !isReservedSkillName(name)
  );
}

function usage() {
  console.log(`Usage: node scripts/sync-to-server.mjs <user@host> [options]

Pushes local skills/ and meta.json into a remote server's skill library.

Options:
  --server <user@host>     SSH target (or positional arg, or env ORCA_SKILL_SYNC_SERVER)
  --identity <path>        Optional SSH private key path (passed to scp/ssh -i)
  --local-library <path>   Local library path (default: $ORCA_SKILL_LIBRARY or ~/.orca-skill-library)
  --remote-library <path>  Remote library path (default: ~/.orca-skill-library)
  --add-only               Only add skills missing on the server; do not overwrite existing ones
  --prune                  Move server-only skills into server's .trash/ recycle bin
  --sync-global            Also copy local globalCategories into server meta.json and run global sync
                           (skills turned off globally follow it too; without it they stay as they are)
  --dry-run                Preview changes on the server without modifying remote files
  -h, --help               Show this help

Examples:
  node scripts/sync-to-server.mjs user@your-server
  node scripts/sync-to-server.mjs user@your-server --dry-run
  node scripts/sync-to-server.mjs user@your-server --sync-global`);
}

function expandLocalHome(rawPath) {
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

// Reject leading '-' (SSH option injection), whitespace, or control chars in server target (v1.0.0 review C-2)
export function validateServerTarget(server) {
  if (typeof server !== 'string' || server.length === 0) return;
  if (server.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(server)) {
    throw new Error(
      `Invalid server address "${server}": must not start with "-" or contain whitespace/control characters.`
    );
  }
}

function posixSingleQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function isIgnoredEntryName(name) {
  return name === '.orca-skill-managed.json' || name === '__pycache__' || name.endsWith('.pyc') || name.toLowerCase() === '.git';
}

function copyDirClean(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const d of entries) {
    if (isIgnoredEntryName(d.name)) continue;
    const src = path.join(srcDir, d.name);
    const dst = path.join(dstDir, d.name);
    const lst = fs.lstatSync(src);
    if (lst.isSymbolicLink()) {
      const target = fs.readlinkSync(src);
      try {
        fs.symlinkSync(target, dst);
      } catch (err) {
        if (process.platform === 'win32' && err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          const resolved = path.resolve(path.dirname(src), target);
          const st = fs.statSync(resolved);
          if (st.isDirectory()) copyDirClean(resolved, dst);
          else fs.copyFileSync(resolved, dst);
        } else {
          throw err;
        }
      }
    } else if (lst.isDirectory()) {
      copyDirClean(src, dst);
    } else if (lst.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

function listValidSkillNames(skillsDir) {
  if (!fs.existsSync(skillsDir)) return [];
  const names = [];
  for (const d of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!isValidSkillName(d.name)) continue;
    const full = path.join(skillsDir, d.name);
    try {
      const st = fs.statSync(full);
      if (!st.isDirectory()) continue;
      if (fs.statSync(path.join(full, 'SKILL.md')).isFile()) {
        names.push(d.name);
      }
    } catch {
      // skip invalid entries
    }
  }
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return names;
}

/**
 * Stages a clean copy of local `skills/` (excluding __pycache__, invalid names, and managed markers)
 * plus optional `meta.json` into `stageDir`.
 */
export function stageLocalLibrary(localLibrary, stageDir) {
  const localSkillsDir = path.join(localLibrary, 'skills');
  if (!fs.existsSync(localSkillsDir)) {
    throw new Error(`Local library skills directory not found: ${localSkillsDir}`);
  }
  const names = listValidSkillNames(localSkillsDir);
  const stagedSkillsDir = path.join(stageDir, 'skills');
  fs.mkdirSync(stagedSkillsDir, { recursive: true });
  for (const name of names) {
    copyDirClean(path.join(localSkillsDir, name), path.join(stagedSkillsDir, name));
  }
  const localMetaPath = path.join(localLibrary, 'meta.json');
  const hasMeta = fs.existsSync(localMetaPath) && fs.statSync(localMetaPath).isFile();
  if (hasMeta) {
    fs.copyFileSync(localMetaPath, path.join(stageDir, 'meta.json'));
  }
  return { skillNames: names, hasMeta };
}

function createArchive(stageDir, archivePath, hasMeta) {
  const tarItems = hasMeta ? ['skills', 'meta.json'] : ['skills'];
  // Run tar with cwd = archive directory and relative paths so Windows drive letters (C:) are not parsed as remote hosts by GNU tar (v1.0.0 review C-7)
  const cwd = path.dirname(archivePath);
  const archiveName = path.basename(archivePath);
  const relStage = path.relative(cwd, stageDir) || '.';
  const res = spawnSync('tar', ['-C', relStage, '-czf', archiveName, ...tarItems], {
    cwd,
    shell: false,
    windowsHide: true,
    encoding: 'utf8',
  });
  if (res.error) {
    throw new Error(`Failed to run tar: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`tar creation failed (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
  try {
    fs.chmodSync(archivePath, 0o600);
  } catch {
    // ignore on platforms/filesystems without POSIX chmod
  }
}

/**
 * Self-contained remote Node.js script (CJS) executed via `node -e` on the server
 * to extract the uploaded archive and safely merge into the remote library.
 */
export function buildRemoteMergeScript() {
  return `'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const rawArchivePath = process.argv[1];
const rawTargetLib = process.argv[2] || '~/.orca-skill-library';
const opts = JSON.parse(process.argv[3] || '{}');

const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Reserved names, same rule as isReservedSkillName in cli/orca-skill.mjs: Object.prototype members,
// Windows device names and a trailing dot are refused so they are never synced into a library.
const OBJECT_PROTOTYPE_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype));
const WINDOWS_DEVICE_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function isReservedSkillName(name) {
  if (OBJECT_PROTOTYPE_KEYS.has(name)) return true;
  if (name.endsWith('.')) return true;
  return WINDOWS_DEVICE_NAME_RE.test(name.split('.')[0]);
}

function isValidSkillName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 && !name.includes('..') && SKILL_NAME_RE.test(name) && !isReservedSkillName(name);
}

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function isIgnored(name) {
  return name === '.orca-skill-managed.json' || name === '__pycache__' || name.endsWith('.pyc') || name.toLowerCase() === '.git';
}

function normalizeForHash(buf) {
  if (buf.includes(0)) return buf;
  let crlfCount = 0;
  for (let i = 0; i < buf.length - 1; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) crlfCount++;
  }
  if (crlfCount === 0) return buf;
  const out = Buffer.allocUnsafe(buf.length - crlfCount);
  let w = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d && i + 1 < buf.length && buf[i + 1] === 0x0a) continue;
    out[w++] = buf[i];
  }
  return out;
}

function hashSkillDir(dirPath) {
  const hash = crypto.createHash('sha256');
  function walk(cur, rel) {
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of entries) {
      if (isIgnored(d.name)) continue;
      const full = path.join(cur, d.name);
      const nextRel = rel ? rel + '/' + d.name : d.name;
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        hash.update('L:' + nextRel + ':' + fs.readlinkSync(full) + '\\n');
      } else if (lst.isDirectory()) {
        hash.update('D:' + nextRel + '\\n');
        walk(full, nextRel);
      } else if (lst.isFile()) {
        const content = normalizeForHash(fs.readFileSync(full));
        hash.update('F:' + nextRel + ':' + content.length + ':');
        hash.update(content);
        hash.update('\\n');
      }
    }
  }
  walk(dirPath, '');
  return hash.digest('hex');
}

function copyDirClean(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const d of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (isIgnored(d.name)) continue;
    const src = path.join(srcDir, d.name);
    const dst = path.join(dstDir, d.name);
    const lst = fs.lstatSync(src);
    if (lst.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(src), dst);
    } else if (lst.isDirectory()) {
      copyDirClean(src, dst);
    } else if (lst.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

function listValidSkillNames(skillsDir) {
  if (!fs.existsSync(skillsDir)) return [];
  const names = [];
  for (const d of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!isValidSkillName(d.name)) continue;
    const full = path.join(skillsDir, d.name);
    try {
      if (fs.statSync(full).isDirectory() && fs.statSync(path.join(full, 'SKILL.md')).isFile()) {
        names.push(d.name);
      }
    } catch {}
  }
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return names;
}

function readJsonSafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  return null;
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmp = path.join(dir, '.' + base + '.tmp.' + process.pid + '.' + crypto.randomBytes(4).toString('hex'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tmp, content, 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw err;
  }
}

function moveSkillToTrash(libraryRoot, skillName, skillDir, prevMeta, reason) {
  const trashRoot = path.join(libraryRoot, '.trash');
  fs.mkdirSync(trashRoot, { recursive: true });
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const ts = '' + now.getUTCFullYear() + pad(now.getUTCMonth() + 1) + pad(now.getUTCDate()) +
    'T' + pad(now.getUTCHours()) + pad(now.getUTCMinutes()) + pad(now.getUTCSeconds()) + 'Z';
  const buildId = (suffix) => {
    const tail = '-' + ts + (suffix || '');
    const maxPrefix = Math.max(1, 220 - tail.length);
    return (skillName.length > maxPrefix ? skillName.slice(0, maxPrefix) : skillName) + tail;
  };
  let id = buildId('');
  let candidate = path.join(trashRoot, id);
  if (fs.existsSync(candidate)) {
    id = buildId('-' + crypto.randomBytes(3).toString('hex'));
    candidate = path.join(trashRoot, id);
  }
  fs.renameSync(skillDir, candidate);
  try {
    const metaDir = path.join(trashRoot, '.meta');
    fs.mkdirSync(metaDir, { recursive: true });
    const sidecar = {
      version: 1,
      id,
      name: skillName,
      trashedAt: now.toISOString(),
      reason: reason || 'prune',
      ...(prevMeta && typeof prevMeta === 'object' && !Array.isArray(prevMeta) ? { meta: prevMeta } : {}),
    };
    writeFileAtomic(path.join(metaDir, id + '.json'), JSON.stringify(sidecar, null, 2) + '\\n');
  } catch {}
  return candidate;
}

// Extract a human-readable error message from a failed remote orca-skill CLI call (v1.0.0 review C-8)
function formatCliError(res) {
  if (res.error) return res.error.message;
  const rawOut = (res.stdout || '').trim();
  if (rawOut) {
    try {
      const parsed = JSON.parse(rawOut);
      if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        return parsed.errors.map((e) => (e && e.message ? e.message : String(e))).join('; ');
      }
    } catch {}
  }
  return (res.stderr || rawOut || '').trim() || ('exit code ' + res.status);
}

// The same lock file and format as cli/src/lock.mjs, repeated because this script runs alone on the
// server, possibly next to an older CLI. meta.json is read first and written last; without the lock
// a change made from the panel in between would be lost.
function lockIsStale(lockPath) {
  let mtimeMs;
  let owner = null;
  try {
    mtimeMs = fs.statSync(lockPath).mtimeMs;
  } catch {
    return false;
  }
  try { owner = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch {}
  if (!owner || typeof owner.token !== 'string') return Date.now() - mtimeMs > 10000;
  if (owner.released === true || !(Date.now() - owner.at < 600000)) return true;
  if (owner.host !== os.hostname()) return false;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (err) {
    return err.code === 'ESRCH';
  }
}

function acquireLock(lib) {
  const lockPath = path.join(lib, '.orca-skill.lock');
  const breakPath = lockPath + '.break';
  const token = crypto.randomBytes(12).toString('hex');
  const deadline = Date.now() + 10000;
  for (;;) {
    try {
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, host: os.hostname(), token, at: Date.now() }), { flag: 'wx' });
      return { lockPath, token };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    if (lockIsStale(lockPath)) {
      // Check again under a second lock, so that a lock someone has just taken over is not deleted.
      try {
        fs.closeSync(fs.openSync(breakPath, 'wx'));
        try {
          if (lockIsStale(lockPath)) fs.rmSync(lockPath, { force: true });
        } finally {
          fs.rmSync(breakPath, { force: true });
        }
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        if (lockIsStale(breakPath)) fs.rmSync(breakPath, { force: true });
      }
    }
    if (Date.now() > deadline) {
      throw new Error('Another orca-skill process is changing the server library; try again in a moment.');
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + Math.floor(Math.random() * 30));
  }
}

function releaseLock(lock) {
  try {
    if (JSON.parse(fs.readFileSync(lock.lockPath, 'utf8')).token === lock.token) fs.rmSync(lock.lockPath, { force: true });
  } catch {}
}

const archivePath = path.resolve(expandHome(rawArchivePath));
const targetLib = path.resolve(expandHome(rawTargetLib));
const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-skill-push-extract-'));
let lock = null;

try {
  const tarRes = spawnSync('tar', ['-xzf', archivePath, '-C', extractDir], { encoding: 'utf8' });
  if (tarRes.error) throw new Error('tar failed: ' + tarRes.error.message);
  if (tarRes.status !== 0) throw new Error('tar failed (exit ' + tarRes.status + '): ' + (tarRes.stderr || tarRes.stdout || '').trim());

  const srcSkillsDir = path.join(extractDir, 'skills');
  const dstSkillsDir = path.join(targetLib, 'skills');
  const srcNames = listValidSkillNames(srcSkillsDir);
  const srcSet = new Set(srcNames);
  const dstNames = listValidSkillNames(dstSkillsDir);

  if (opts.prune && srcNames.length === 0) {
    throw new Error('Refusing --prune because the pushed library contains 0 valid skills.');
  }

  if (!opts.dryRun) {
    fs.mkdirSync(dstSkillsDir, { recursive: true });
    lock = acquireLock(targetLib);
    // CLI processes started below work under this lock instead of waiting for it.
    process.env.ORCA_SKILL_LOCK_TOKEN = lock.token;
  }

  const srcMeta = readJsonSafe(path.join(extractDir, 'meta.json'));
  const dstMetaPath = path.join(targetLib, 'meta.json');
  const dstMeta = readJsonSafe(dstMetaPath) || { version: 1, skills: {} };
  const existingSkillsMeta = dstMeta.skills && typeof dstMeta.skills === 'object' && !Array.isArray(dstMeta.skills) ? dstMeta.skills : {};

  const cliBinCandidates = [
    path.join(targetLib, 'bin', 'orca-skill'),
    path.join(targetLib, 'bin', 'orca-skill.mjs'),
  ];
  const cliBin = cliBinCandidates.find((p) => fs.existsSync(p)) || null;

  const added = [];
  const updated = [];
  const skipped = [];
  const unchanged = [];
  const pruned = [];
  const pruneFailed = [];
  const replacedTrashPaths = Object.create(null);
  let pruneCliMissing = false;

  for (const name of srcNames) {
    const srcSkill = path.join(srcSkillsDir, name);
    const dstSkill = path.join(dstSkillsDir, name);
    if (!fs.existsSync(dstSkill)) {
      added.push(name);
      if (!opts.dryRun) {
        const tmp = path.join(dstSkillsDir, '.sync-' + name + '-' + crypto.randomBytes(4).toString('hex'));
        // Clean up skills/.sync-* if copy or rename fails partway (v1.0.0 review C-4)
        try {
          copyDirClean(srcSkill, tmp);
          fs.renameSync(tmp, dstSkill);
        } catch (err) {
          fs.rmSync(tmp, { recursive: true, force: true });
          throw err;
        }
      }
      continue;
    }

    if (hashSkillDir(srcSkill) === hashSkillDir(dstSkill)) {
      unchanged.push(name);
      continue;
    }

    if (opts.addOnly) {
      skipped.push(name);
      continue;
    }

    updated.push(name);
    if (!opts.dryRun) {
      const rand = crypto.randomBytes(4).toString('hex');
      const tmpNew = path.join(dstSkillsDir, '.sync-new-' + name + '-' + rand);
      const tmpOld = path.join(dstSkillsDir, '.sync-old-' + name + '-' + rand);
      let movedOld = false;
      // Clean up skills/.sync-new-* on any copy/rename failure and roll back dstSkill if swapped (v1.0.0 review C-4)
      try {
        copyDirClean(srcSkill, tmpNew);
        fs.renameSync(dstSkill, tmpOld);
        movedOld = true;
        fs.renameSync(tmpNew, dstSkill);
      } catch (err) {
        if (movedOld) {
          try { if (!fs.existsSync(dstSkill)) fs.renameSync(tmpOld, dstSkill); } catch {}
        }
        fs.rmSync(tmpNew, { recursive: true, force: true });
        throw err;
      }
      // Record server trash path so caller can print exact backup location (v1.0.0 review C-1)
      replacedTrashPaths[name] = moveSkillToTrash(targetLib, name, tmpOld, existingSkillsMeta[name] || null, 'replace');
    }
  }

  if (opts.prune) {
    for (const name of dstNames) {
      if (!srcSet.has(name)) {
        if (opts.dryRun) {
          pruned.push(name);
          continue;
        }
        // Prefer server CLI 'remove' so registered workspaces and global dirs are cleaned before trashing (v1.0.0 review C-3)
        if (cliBin) {
          const rmRun = spawnSync(process.execPath, [cliBin, 'remove', '--library', targetLib, '--json', '--', name], { encoding: 'utf8' });
          if (rmRun.status === 0) {
            pruned.push(name);
          } else {
            pruneFailed.push({ name, error: formatCliError(rmRun) });
          }
        } else {
          pruneCliMissing = true;
          pruned.push(name);
          moveSkillToTrash(targetLib, name, path.join(dstSkillsDir, name), existingSkillsMeta[name] || null, 'prune');
        }
      }
    }
  }

  const localGlobalCategories = Array.isArray(srcMeta && srcMeta.globalCategories)
    ? srcMeta.globalCategories.filter((c) => typeof c === 'string')
    : [];
  let targetGlobalCategories = Array.isArray(dstMeta.globalCategories)
    ? dstMeta.globalCategories.filter((c) => typeof c === 'string')
    : [];

  let metaUpdated = false;
  if (srcMeta) {
    const mergedSkills = { ...existingSkillsMeta };
    const srcSkillsMeta = srcMeta.skills && typeof srcMeta.skills === 'object' && !Array.isArray(srcMeta.skills) ? srcMeta.skills : {};
    for (const name of srcNames) {
      if (Object.prototype.hasOwnProperty.call(srcSkillsMeta, name)) {
        if (opts.addOnly && Object.prototype.hasOwnProperty.call(mergedSkills, name)) continue;
        mergedSkills[name] = srcSkillsMeta[name];
      } else if (!opts.addOnly && Object.prototype.hasOwnProperty.call(mergedSkills, name)) {
        // Clear server tags/metadata when source no longer has an entry for this skill (v1.0.0 review C-5)
        delete mergedSkills[name];
      }
    }
    // "Turned off globally" goes with the global categories: without --sync-global the server
    // keeps its own setting, with it the local one.
    const offSource = opts.syncGlobal ? srcSkillsMeta : existingSkillsMeta;
    for (const name of srcNames) {
      const { globalOff, ...rest } = mergedSkills[name] || {};
      if (offSource[name] && offSource[name].globalOff === true) mergedSkills[name] = { ...rest, globalOff: true };
      else if (globalOff !== undefined && Object.keys(rest).length > 0) mergedSkills[name] = rest;
      else if (globalOff !== undefined) delete mergedSkills[name];
    }
    if (opts.prune) {
      for (const name of pruned) delete mergedSkills[name];
    }
    const nextMeta = {
      ...dstMeta,
      version: typeof dstMeta.version === 'number' ? dstMeta.version : 1,
      skills: mergedSkills,
    };
    if (opts.syncGlobal) {
      nextMeta.globalCategories = [...localGlobalCategories];
      targetGlobalCategories = [...localGlobalCategories];
    }
    const prevJson = fs.existsSync(dstMetaPath) ? fs.readFileSync(dstMetaPath, 'utf8') : '';
    const nextJson = JSON.stringify(nextMeta, null, 2) + '\\n';
    if (prevJson !== nextJson) {
      metaUpdated = true;
      if (!opts.dryRun) writeFileAtomic(dstMetaPath, nextJson);
    }
  }

  let globalSyncRan = false;
  let globalSyncError = null;
  let mirrorsResynced = false;
  let resyncError = null;
  if (!opts.dryRun && cliBin) {
    const shouldRunGlobalSync =
      opts.syncGlobal ||
      (targetGlobalCategories.length > 0 && (added.length > 0 || pruned.length > 0 || metaUpdated));
    if (shouldRunGlobalSync) {
      const syncRun = spawnSync(process.execPath, [cliBin, 'global', 'sync', '--library', targetLib, '--json'], { encoding: 'utf8' });
      globalSyncRan = syncRun.status === 0;
      if (!globalSyncRan) globalSyncError = formatCliError(syncRun);
    }
    if (updated.length > 0) {
      const resyncRun = spawnSync(process.execPath, [cliBin, 'resync', '--library', targetLib, '--json', '--', ...updated], { encoding: 'utf8' });
      mirrorsResynced = resyncRun.status === 0;
      if (!mirrorsResynced) resyncError = formatCliError(resyncRun);
    }
  }

  process.stdout.write(JSON.stringify({
    targetLibrary: targetLib,
    added,
    updated,
    skipped,
    unchanged,
    pruned,
    pruneFailed,
    pruneCliMissing,
    replacedTrashPaths,
    metaUpdated,
    localGlobalCategories,
    globalSyncRan,
    globalSyncError,
    mirrorsResynced,
    resyncError,
    syncGlobal: Boolean(opts.syncGlobal),
    dryRun: Boolean(opts.dryRun),
  }) + '\\n');
} finally {
  if (lock) releaseLock(lock);
  fs.rmSync(extractDir, { recursive: true, force: true });
  if (opts.cleanupArchive !== false) {
    fs.rmSync(archivePath, { force: true });
  }
}
`;
}

function uploadArchiveViaScp(server, localArchivePath, remoteArchiveName, identityPath, { onSpawn } = {}) {
  // Run scp with cwd = temp dir and relative filename so Windows drive letters (C:) are not parsed as remote hosts (v1.0.0 review C-7)
  const cwd = path.dirname(localArchivePath);
  const archiveName = path.basename(localArchivePath);
  const scpArgs = [];
  if (identityPath) scpArgs.push('-i', identityPath);
  // '--' terminates SCP options so target can never be parsed as a flag (v1.0.0 review C-2)
  // Uploading to `<server>:<filename>` places the archive in remote $HOME (owner-private), not /tmp.
  scpArgs.push('--', archiveName, `${server}:${remoteArchiveName}`);

  return new Promise((resolve, reject) => {
    const child = spawn('scp', scpArgs, {
      cwd,
      shell: false,
      stdio: 'inherit',
    });
    if (onSpawn) onSpawn(child);
    child.on('error', (err) => reject(new Error(`Failed to run scp: ${err.message}`)));
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`scp exited with status ${code}`));
      else resolve();
    });
  });
}

function buildRemoteNodeFinder() {
  return (
    'NODE_BIN=$(command -v node 2>/dev/null || true); ' +
    'if [ -z "$NODE_BIN" ]; then ' +
    'for c in "$HOME/.volta/bin/node" "$HOME/.fnm/aliases/default/bin/node" "$HOME/.local/share/mise/shims/node" /usr/local/bin/node /usr/bin/node "$HOME"/.nvm/versions/node/*/bin/node; do ' +
    'if [ -x "$c" ]; then NODE_BIN="$c"; break; fi; ' +
    'done; fi; ' +
    'if [ -z "$NODE_BIN" ]; then echo "Node.js 20+ not found on remote PATH (checked PATH, volta, fnm, mise, nvm, /usr/local/bin/node)" >&2; exit 127; fi'
  );
}

function runRemoteMergeViaSsh(server, remoteArchiveName, remoteLibrary, mergeOpts, identityPath, { onSpawn } = {}) {
  const scriptB64 = Buffer.from(buildRemoteMergeScript(), 'utf8').toString('base64');
  const optsJson = JSON.stringify(mergeOpts);
  const remoteArchiveExpr = `"$HOME"/${posixSingleQuote(remoteArchiveName)}`;
  const remoteCmd =
    `chmod 600 ${remoteArchiveExpr} 2>/dev/null || true; ` +
    `${buildRemoteNodeFinder()}; ` +
    `"$NODE_BIN" -e "eval(Buffer.from(${posixSingleQuote(scriptB64)},'base64').toString('utf8'))" ` +
    `${remoteArchiveExpr} ${posixSingleQuote(remoteLibrary)} ${posixSingleQuote(optsJson)}`;

  const sshArgs = [];
  if (identityPath) sshArgs.push('-i', identityPath);
  // '--' terminates SSH options so server target can never be parsed as a flag (v1.0.0 review C-2)
  sshArgs.push('--', server, remoteCmd);

  return new Promise((resolve, reject) => {
    const child = spawn('ssh', sshArgs, {
      shell: false,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    if (onSpawn) onSpawn(child);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      // Forward ssh stderr live so interactive prompts/warnings are visible immediately (v1.0.0 review C-8)
      process.stderr.write(chunk);
    });
    child.on('error', (err) => reject(new Error(`Failed to run ssh: ${err.message}`)));
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ssh exited with status ${code}: ${stderr.trim() || stdout.trim() || 'no error output'}`));
        return;
      }
      const start = stdout.indexOf('{');
      if (start === -1) {
        reject(new Error(`Unexpected remote output: ${stdout.trim() || '(empty)'}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.slice(start)));
      } catch (err) {
        reject(new Error(`Could not parse remote summary JSON: ${err.message}`));
      }
    });
  });
}

function cleanupRemoteArchiveBestEffort(server, remoteArchiveName, identityPath) {
  // Do NOT force BatchMode=yes so interactive password auth can clean up the uploaded archive;
  // if cleanup still fails, print the exact remote path for manual deletion (v1.0.0 review C-4)
  const sshArgs = [];
  if (identityPath) sshArgs.push('-i', identityPath);
  // '--' terminates SSH options (v1.0.0 review C-2)
  sshArgs.push('--', server, `rm -f "$HOME"/${posixSingleQuote(remoteArchiveName)}`);
  let failed = false;
  try {
    const res = spawnSync('ssh', sshArgs, { shell: false, windowsHide: true, stdio: 'inherit', timeout: 30_000 });
    if (res.error || res.status !== 0) failed = true;
  } catch {
    failed = true;
  }
  if (failed) {
    console.error(`warning: 无法自动清理远端临时归档，请手动删除: ${server}:~/${remoteArchiveName}`);
  }
}

export function parseArgs(argv) {
  const opts = {
    server: process.env.ORCA_SKILL_SYNC_SERVER || '',
    identity: '',
    localLibrary: process.env.ORCA_SKILL_LIBRARY || path.join(os.homedir(), '.orca-skill-library'),
    remoteLibrary: '~/.orca-skill-library',
    addOnly: false,
    prune: false,
    syncGlobal: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--server' && argv[i + 1]) {
      opts.server = argv[++i];
    } else if ((arg === '--identity' || arg === '-i') && argv[i + 1]) {
      opts.identity = argv[++i];
    } else if (arg === '--local-library' && argv[i + 1]) {
      opts.localLibrary = argv[++i];
    } else if (arg === '--remote-library' && argv[i + 1]) {
      opts.remoteLibrary = argv[++i];
    } else if (arg === '--add-only') {
      opts.addOnly = true;
    } else if (arg === '--prune') {
      opts.prune = true;
    } else if (arg === '--sync-global') {
      opts.syncGlobal = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (!arg.startsWith('-') && !opts.server) {
      opts.server = arg;
    } else {
      throw new Error(`Unknown argument: ${arg} (use --help)`);
    }
  }
  if (!opts.help && opts.server) {
    validateServerTarget(opts.server);
  }
  if (opts.identity) {
    // Expand leading ~/ or ~\ because Windows OpenSSH does not expand ~\ (v1.0.0 review C-8)
    opts.identity = expandLocalHome(opts.identity);
  }
  opts.localLibrary = path.resolve(expandLocalHome(opts.localLibrary));
  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exitCode = 1;
    return;
  }

  if (opts.help) {
    usage();
    return;
  }
  if (!opts.server) {
    console.error('error: missing server address (e.g. user@your-server). Use --help for usage.');
    process.exitCode = 1;
    return;
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-skill-push-'));
  const stageDir = path.join(tempRoot, 'stage');
  const archivePath = path.join(tempRoot, 'library.tar.gz');
  const remoteArchiveName = `.orca-skill-push-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.tar.gz`;

  let uploaded = false;
  let merged = false;
  let activeChild = null;

  // Clean up local temp directory on SIGINT/SIGTERM and warn if a remote archive may remain (v1.0.0 review C-4)
  const onSignal = (sig) => {
    if (activeChild && !activeChild.killed) {
      try {
        activeChild.kill(sig);
      } catch {
        // ignore
      }
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
    if (uploaded && !merged) {
      console.error(`warning: 同步已中断，如远端残留临时归档请手动删除: ${opts.server}:~/${remoteArchiveName}`);
    }
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    console.log(`正在打包本机 skill 库 (${opts.localLibrary})...`);
    const staged = stageLocalLibrary(opts.localLibrary, stageDir);
    if (opts.prune && staged.skillNames.length === 0) {
      throw new Error('Refusing --prune because the local library contains 0 valid skills.');
    }
    createArchive(stageDir, archivePath, staged.hasMeta);

    console.log(`正在上传 ${staged.skillNames.length} 个 skill 到 ${opts.server}...`);
    await uploadArchiveViaScp(opts.server, archivePath, remoteArchiveName, opts.identity, {
      onSpawn: (child) => {
        activeChild = child;
      },
    });
    activeChild = null;
    uploaded = true;

    console.log(`正在${opts.dryRun ? '预览' : '合并到'}服务器库 (${opts.remoteLibrary})...`);
    const summary = await runRemoteMergeViaSsh(
      opts.server,
      remoteArchiveName,
      opts.remoteLibrary,
      {
        addOnly: opts.addOnly,
        prune: opts.prune,
        syncGlobal: opts.syncGlobal,
        dryRun: opts.dryRun,
      },
      opts.identity,
      {
        onSpawn: (child) => {
          activeChild = child;
        },
      }
    );
    activeChild = null;
    merged = true;

    const prefix = opts.dryRun ? '[预览] ' : '';
    console.log(`${prefix}服务器库路径: ${summary.targetLibrary}`);
    console.log(
      `${prefix}推送结果: 新增 ${summary.added.length} 个，更新 ${summary.updated.length} 个，` +
        (opts.addOnly ? `跳过已有差异 ${summary.skipped.length} 个，` : '') +
        `无变化 ${summary.unchanged.length} 个` +
        (opts.prune ? `，移入回收站 ${summary.pruned.length} 个` : '')
    );
    if (summary.added.length > 0) console.log(`  新增: ${summary.added.join(', ')}`);
    if (summary.updated.length > 0) {
      console.log(`  更新: ${summary.updated.join(', ')}`);
      if (!opts.dryRun && summary.replacedTrashPaths) {
        for (const name of summary.updated) {
          const trashPath = summary.replacedTrashPaths[name];
          if (trashPath) {
            // Explicitly show server recycle bin path for overwritten skills (v1.0.0 review C-1)
            console.log(`  ${name}: 旧版本已移入回收站：${trashPath}`);
          }
        }
      }
    }
    if (summary.skipped.length > 0) console.log(`  跳过: ${summary.skipped.join(', ')}`);
    if (summary.pruned.length > 0) console.log(`  移入回收站: ${summary.pruned.join(', ')}`);
    if (Array.isArray(summary.pruneFailed) && summary.pruneFailed.length > 0) {
      for (const item of summary.pruneFailed) {
        console.error(`  警告: 服务器清理 ${item.name} 失败（已保留未删除）: ${item.error}`);
      }
    }
    if (summary.pruneCliMissing) {
      console.error('  警告: 服务器未安装 bin/orca-skill，--prune 仅移除了库目录，未自动清理工作区/全局链接。');
    }
    if (summary.metaUpdated) console.log(`  分类/标签 (meta.json): 已同步`);
    if (summary.globalSyncRan) console.log(`  服务器全局分类: 已自动执行 global sync`);
    else if (summary.globalSyncError) {
      // Surface remote global sync failure instead of silently ignoring it (v1.0.0 review C-8)
      console.error(`  警告: 服务器全局分类同步 (global sync) 失败: ${summary.globalSyncError}`);
    }
    if (summary.mirrorsResynced) console.log(`  镜像副本: 已自动刷新服务器工作区/全局镜像`);
    else if (summary.resyncError) {
      // Surface remote resync failure instead of silently ignoring it (v1.0.0 review C-8)
      console.error(`  警告: 刷新服务器镜像副本 (resync) 失败: ${summary.resyncError}`);
    }
    if (!opts.syncGlobal && summary.localGlobalCategories.length > 0) {
      console.log(
        `  提示: 本机设置了全局分类 (${summary.localGlobalCategories.join(', ')})，` +
          '服务器默认未自动应用；如需同步全局分类，请加 --sync-global。'
      );
    }
    if (!opts.dryRun) {
      console.log('完成！在 Orca 的 Skill Loadout 面板中点「刷新」即可看到最新列表。');
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    fs.rmSync(tempRoot, { recursive: true, force: true });
    if (uploaded && !merged) {
      cleanupRemoteArchiveBestEffort(opts.server, remoteArchiveName, opts.identity);
    }
  }
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((err) => {
    console.error(`error: ${err && err.message ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
