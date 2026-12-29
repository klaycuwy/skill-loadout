#!/usr/bin/env node
/**
 * Sync skills/ and meta.json from a remote Linux server's ~/.orca-skill-library
 * into the local machine's ~/.orca-skill-library (Windows, macOS, or Linux).
 *
 * Uses raw binary streaming via `ssh` + `tar` so it works cleanly on Windows PowerShell 5.1+
 * without pipe encoding corruption, never overwrites local `workspaces.json` or `bin/`,
 * and preserves local-only skills unless `--prune` is passed.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LOCK_TOKEN_ENV, acquireLibraryLock, heldLockToken, releaseLibraryLock } from '../cli/orca-skill.mjs';

function usage() {
  console.log(`Usage: node scripts/sync-from-server.mjs <user@host> [options]

Pulls skills/ and meta.json from a remote server's skill library into your local library.

Options:
  --server <user@host>     SSH target (or positional arg, or env ORCA_SKILL_SYNC_SERVER)
  --identity <path>        Optional SSH private key path (passed to ssh -i)
  --remote-library <path>  Remote library path (default: ~/.orca-skill-library)
  --local-library <path>   Local library path (default: $ORCA_SKILL_LIBRARY or ~/.orca-skill-library)
  --add-only               Only add skills missing locally; do not overwrite existing ones
  --prune                  Remove local skills that do not exist on the server
  --sync-global            Also copy server globalCategories into local meta.json and run global sync
                           (skills turned off globally follow it too; without it they stay as they are)
  --dry-run                Preview changes without modifying local files
  -h, --help               Show this help

Examples:
  node scripts/sync-from-server.mjs user@your-server
  node scripts/sync-from-server.mjs user@your-server --dry-run
  node scripts/sync-from-server.mjs user@your-server --sync-global`);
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

// Extract a human-readable error message from a failed orca-skill CLI invocation (v1.0.0 review C-8)
function formatCliError(res) {
  if (res.error) return res.error.message;
  const rawOut = (res.stdout || '').trim();
  if (rawOut) {
    try {
      const parsed = JSON.parse(rawOut);
      if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        return parsed.errors.map((e) => (e && e.message ? e.message : String(e))).join('; ');
      }
    } catch {
      // fall through to raw output
    }
  }
  const combined = (res.stderr || rawOut || '').trim();
  return combined || `exit code ${res.status}`;
}

function resolveLocalCliPath(localLibrary) {
  const candidates = [
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'orca-skill.mjs'),
    path.join(localLibrary, 'bin', 'orca-skill.mjs'),
    path.join(localLibrary, 'bin', 'orca-skill'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// Track active local temp directories so SIGINT/SIGTERM can clean them up on interrupt (v1.0.0 review C-4)
const activeTempPaths = new Set();

function cleanupTrackedTempPaths() {
  for (const p of Array.from(activeTempPaths)) {
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
    activeTempPaths.delete(p);
  }
}

function posixSingleQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function remoteShellPath(rawPath) {
  const trimmed = rawPath.trim() || '~/.orca-skill-library';
  if (trimmed === '~') return '"$HOME"';
  if (trimmed.startsWith('~/')) return `"$HOME"/${posixSingleQuote(trimmed.slice(2))}`;
  return posixSingleQuote(trimmed);
}

function readJsonSafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // ignore missing or corrupt file
  }
  return null;
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmp = path.join(dir, `.${base}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tmp, content, 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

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

function isIgnoredEntryName(name) {
  return name === '.orca-skill-managed.json' || name === '__pycache__' || name.endsWith('.pyc') || name.toLowerCase() === '.git';
}

function normalizeForHash(buf) {
  // Treat buffers containing NUL bytes as binary; strip CR only when followed by LF at the raw
  // byte level so non-UTF-8 files are hashed losslessly while CRLF/LF differences stay ignored.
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

/** Deterministic content digest of a skill folder to detect whether anything changed. */
function hashSkillDir(dirPath) {
  const hash = crypto.createHash('sha256');
  function walk(cur, rel) {
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of entries) {
      if (isIgnoredEntryName(d.name)) continue;
      const full = path.join(cur, d.name);
      const nextRel = rel ? `${rel}/${d.name}` : d.name;
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        hash.update(`L:${nextRel}:${fs.readlinkSync(full)}\n`);
      } else if (lst.isDirectory()) {
        hash.update(`D:${nextRel}\n`);
        walk(full, nextRel);
      } else if (lst.isFile()) {
        const content = normalizeForHash(fs.readFileSync(full));
        hash.update(`F:${nextRel}:${content.length}:`);
        hash.update(content);
        hash.update('\n');
      }
    }
  }
  walk(dirPath, '');
  return hash.digest('hex');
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

function moveSkillToTrash(libraryRoot, skillName, skillDir, prevSkillMeta, reason = 'prune') {
  const trashRoot = path.join(libraryRoot, '.trash');
  fs.mkdirSync(trashRoot, { recursive: true });
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const ts =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T` +
    `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  const buildId = (suffix = '') => {
    const tail = `-${ts}${suffix}`;
    const maxPrefix = Math.max(1, 220 - tail.length);
    return `${skillName.length > maxPrefix ? skillName.slice(0, maxPrefix) : skillName}${tail}`;
  };
  let id = buildId();
  let candidate = path.join(trashRoot, id);
  if (fs.existsSync(candidate)) {
    id = buildId(`-${crypto.randomBytes(3).toString('hex')}`);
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
      reason,
      ...(prevSkillMeta && typeof prevSkillMeta === 'object' && !Array.isArray(prevSkillMeta)
        ? { meta: prevSkillMeta }
        : {}),
    };
    writeFileAtomic(path.join(metaDir, `${id}.json`), JSON.stringify(sidecar, null, 2) + '\n');
  } catch {
    // best-effort sidecar
  }
  return candidate;
}

/**
 * Merges extracted server library (`skills/` and optional `meta.json`) into `localLibrary`.
 * Never touches `workspaces.json` or `bin/`.
 */
export function applySyncedLibrary(options) {
  if (options.dryRun) return mergeSyncedLibrary(options);
  // Same lock as the CLI: meta.json is read at the start and written at the end, and a panel
  // change in between would be lost.
  if (!acquireLibraryLock(options.localLibrary)) {
    throw new Error('Another orca-skill process is changing the local library; try again in a moment.');
  }
  try {
    return mergeSyncedLibrary(options);
  } finally {
    releaseLibraryLock();
  }
}

function mergeSyncedLibrary({
  extractedDir,
  localLibrary,
  addOnly = false,
  prune = false,
  syncGlobal = false,
  dryRun = false,
  cliPath,
}) {
  const remoteSkillsDir = path.join(extractedDir, 'skills');
  const localSkillsDir = path.join(localLibrary, 'skills');
  const remoteNames = listValidSkillNames(remoteSkillsDir);
  const remoteSet = new Set(remoteNames);
  const localNames = listValidSkillNames(localSkillsDir);

  if (prune && remoteNames.length === 0) {
    throw new Error('Refusing --prune because the source library contains 0 valid skills.');
  }

  const remoteMeta = readJsonSafe(path.join(extractedDir, 'meta.json'));
  const localMetaPath = path.join(localLibrary, 'meta.json');
  const localMeta = readJsonSafe(localMetaPath) || { version: 1, skills: {} };
  const existingSkillsMeta =
    localMeta.skills && typeof localMeta.skills === 'object' && !Array.isArray(localMeta.skills)
      ? localMeta.skills
      : {};

  const added = [];
  const updated = [];
  const skipped = [];
  const unchanged = [];
  const pruned = [];
  const pruneFailed = [];
  const replacedTrashPaths = Object.create(null);
  let pruneCliMissing = false;

  if (!dryRun) {
    fs.mkdirSync(localSkillsDir, { recursive: true });
  }

  for (const name of remoteNames) {
    const srcSkill = path.join(remoteSkillsDir, name);
    const dstSkill = path.join(localSkillsDir, name);
    if (!fs.existsSync(dstSkill)) {
      added.push(name);
      if (!dryRun) {
        const tmp = path.join(localSkillsDir, `.sync-${name}-${crypto.randomBytes(4).toString('hex')}`);
        activeTempPaths.add(tmp);
        // Clean up skills/.sync-* if copy or rename fails partway (v1.0.0 review C-4)
        try {
          copyDirClean(srcSkill, tmp);
          fs.renameSync(tmp, dstSkill);
        } catch (err) {
          fs.rmSync(tmp, { recursive: true, force: true });
          throw err;
        } finally {
          activeTempPaths.delete(tmp);
        }
      }
      continue;
    }

    if (hashSkillDir(srcSkill) === hashSkillDir(dstSkill)) {
      unchanged.push(name);
      continue;
    }

    // --add-only keeps existing local skills untouched when they differ from server (v1.0.0 review C-1)
    if (addOnly) {
      skipped.push(name);
      continue;
    }

    updated.push(name);
    if (!dryRun) {
      const rand = crypto.randomBytes(4).toString('hex');
      const tmpNew = path.join(localSkillsDir, `.sync-new-${name}-${rand}`);
      const tmpOld = path.join(localSkillsDir, `.sync-old-${name}-${rand}`);
      activeTempPaths.add(tmpNew);
      let movedOld = false;
      // Clean up skills/.sync-new-* on any copy/rename failure and roll back dstSkill if swapped (v1.0.0 review C-4)
      try {
        copyDirClean(srcSkill, tmpNew);
        fs.renameSync(dstSkill, tmpOld);
        movedOld = true;
        fs.renameSync(tmpNew, dstSkill);
      } catch (err) {
        if (movedOld) {
          try {
            if (!fs.existsSync(dstSkill)) fs.renameSync(tmpOld, dstSkill);
          } catch {
            // ignore rollback error
          }
        }
        fs.rmSync(tmpNew, { recursive: true, force: true });
        throw err;
      } finally {
        activeTempPaths.delete(tmpNew);
      }
      // Record trash path so main() can print the exact backup location (v1.0.0 review C-1)
      replacedTrashPaths[name] = moveSkillToTrash(
        localLibrary,
        name,
        tmpOld,
        existingSkillsMeta[name] || null,
        'replace'
      );
    }
  }

  if (prune) {
    const resolvedCli = cliPath !== undefined ? cliPath : resolveLocalCliPath(localLibrary);
    for (const name of localNames) {
      if (!remoteSet.has(name)) {
        if (dryRun) {
          pruned.push(name);
          continue;
        }
        // Prefer `orca-skill remove` so workspace links/mirrors and global entries are cleaned before trashing (v1.0.0 review C-3)
        if (resolvedCli && fs.existsSync(resolvedCli)) {
          const rmRes = spawnSync(
            process.execPath,
            [resolvedCli, 'remove', '--library', localLibrary, '--json', '--', name],
            // The child works under the lock this process already holds.
            { shell: false, windowsHide: true, encoding: 'utf8', env: { ...process.env, [LOCK_TOKEN_ENV]: heldLockToken() || '' } }
          );
          if (rmRes.status === 0) {
            pruned.push(name);
          } else {
            pruneFailed.push({ name, error: formatCliError(rmRes) });
          }
        } else {
          pruneCliMissing = true;
          pruned.push(name);
          moveSkillToTrash(localLibrary, name, path.join(localSkillsDir, name), existingSkillsMeta[name] || null, 'prune');
        }
      }
    }
  }

  // Merge meta.json (categories/tags & source metadata)
  const serverGlobalCategories = Array.isArray(remoteMeta?.globalCategories)
    ? remoteMeta.globalCategories.filter((c) => typeof c === 'string')
    : [];

  let localGlobalCategories = Array.isArray(localMeta.globalCategories)
    ? localMeta.globalCategories.filter((c) => typeof c === 'string')
    : [];

  let metaUpdated = false;
  if (remoteMeta) {
    const mergedSkills = {
      ...(localMeta.skills && typeof localMeta.skills === 'object' && !Array.isArray(localMeta.skills)
        ? localMeta.skills
        : {}),
    };
    const remoteSkillsMeta =
      remoteMeta.skills && typeof remoteMeta.skills === 'object' && !Array.isArray(remoteMeta.skills)
        ? remoteMeta.skills
        : {};

    for (const name of remoteNames) {
      if (Object.prototype.hasOwnProperty.call(remoteSkillsMeta, name)) {
        if (addOnly && Object.prototype.hasOwnProperty.call(mergedSkills, name)) continue;
        mergedSkills[name] = remoteSkillsMeta[name];
      } else if (!addOnly && Object.prototype.hasOwnProperty.call(mergedSkills, name)) {
        // Clear local tags/metadata when source no longer has an entry for this skill (v1.0.0 review C-5)
        delete mergedSkills[name];
      }
    }
    // "Turned off globally" goes with the global categories: without --sync-global this machine
    // keeps its own setting, with it the server's.
    const offSource = syncGlobal ? remoteSkillsMeta : (localMeta.skills || {});
    for (const name of remoteNames) {
      const { globalOff, ...rest } = mergedSkills[name] || {};
      if (offSource[name]?.globalOff === true) mergedSkills[name] = { ...rest, globalOff: true };
      else if (globalOff !== undefined && Object.keys(rest).length > 0) mergedSkills[name] = rest;
      else if (globalOff !== undefined) delete mergedSkills[name];
    }
    if (prune) {
      for (const name of pruned) {
        delete mergedSkills[name];
      }
    }

    const nextMeta = {
      ...localMeta,
      version: typeof localMeta.version === 'number' ? localMeta.version : 1,
      skills: mergedSkills,
    };
    if (syncGlobal) {
      nextMeta.globalCategories = [...serverGlobalCategories];
      localGlobalCategories = [...serverGlobalCategories];
    }

    const prevJson = fs.existsSync(localMetaPath) ? fs.readFileSync(localMetaPath, 'utf8') : '';
    const nextJson = JSON.stringify(nextMeta, null, 2) + '\n';
    if (prevJson !== nextJson) {
      metaUpdated = true;
      if (!dryRun) {
        writeFileAtomic(localMetaPath, nextJson);
      }
    }
  }

  return {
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
    serverGlobalCategories,
    syncGlobal,
    dryRun,
  };
}

function downloadArchiveViaSsh(server, remoteLibrary, archivePath, identityPath, { onSpawn } = {}) {
  const remoteDirExpr = remoteShellPath(remoteLibrary);
  const remoteCmd = [
    `LIB=${remoteDirExpr}`,
    `if [ ! -d "$LIB/skills" ]; then echo "Remote library skills directory not found: $LIB/skills" >&2; exit 2; fi`,
    `if [ -f "$LIB/meta.json" ]; then tar -C "$LIB" -czf - skills meta.json; else tar -C "$LIB" -czf - skills; fi`,
  ].join('; ');

  const sshArgs = [];
  if (identityPath) sshArgs.push('-i', identityPath);
  // '--' terminates SSH options so server target can never be parsed as a flag (v1.0.0 review C-2)
  sshArgs.push('--', server, remoteCmd);

  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(archivePath);
    const child = spawn('ssh', sshArgs, {
      shell: false,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    if (onSpawn) onSpawn(child);
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      // Forward ssh stderr live so interactive prompts/warnings are visible immediately (v1.0.0 review C-8)
      process.stderr.write(chunk);
    });
    child.stdout.pipe(out);

    let streamErr = null;
    out.on('error', (err) => {
      streamErr = err;
    });

    child.on('error', (err) => {
      out.destroy();
      reject(new Error(`Failed to run ssh: ${err.message}`));
    });
    child.on('close', (code) => {
      out.end(() => {
        if (streamErr) {
          reject(streamErr);
        } else if (code !== 0) {
          reject(new Error(`ssh exited with status ${code}: ${stderr.trim() || 'no error output'}`));
        } else {
          resolve();
        }
      });
    });
  });
}

function extractArchive(archivePath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  // Run tar with cwd = archive directory and relative paths so Windows drive letters (C:) are not parsed as remote hosts by GNU tar (v1.0.0 review C-7)
  const cwd = path.dirname(archivePath);
  const archiveName = path.basename(archivePath);
  const relDest = path.relative(cwd, destDir) || '.';
  const res = spawnSync('tar', ['-xzf', archiveName, '-C', relDest], {
    cwd,
    shell: false,
    windowsHide: true,
    encoding: 'utf8',
  });
  if (res.error) {
    throw new Error(`Failed to run tar: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`tar extraction failed (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
}

export function parseArgs(argv) {
  const opts = {
    server: process.env.ORCA_SKILL_SYNC_SERVER || '',
    identity: '',
    remoteLibrary: '~/.orca-skill-library',
    localLibrary: process.env.ORCA_SKILL_LIBRARY || path.join(os.homedir(), '.orca-skill-library'),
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
    } else if (arg === '--remote-library' && argv[i + 1]) {
      opts.remoteLibrary = argv[++i];
    } else if (arg === '--local-library' && argv[i + 1]) {
      opts.localLibrary = argv[++i];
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

  fs.mkdirSync(opts.localLibrary, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(opts.localLibrary, '.sync-tmp-'));
  activeTempPaths.add(tempRoot);
  const archivePath = path.join(tempRoot, 'library.tar.gz');
  const extractedDir = path.join(tempRoot, 'extracted');

  let activeChild = null;
  // Clean up local .sync-tmp-* and skills/.sync-* temp directories on SIGINT/SIGTERM (v1.0.0 review C-4)
  const onSignal = (sig) => {
    if (activeChild && !activeChild.killed) {
      try {
        activeChild.kill(sig);
      } catch {
        // ignore
      }
    }
    cleanupTrackedTempPaths();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    console.log(`正在从 ${opts.server}:${opts.remoteLibrary} 拉取 skill 库...`);
    await downloadArchiveViaSsh(opts.server, opts.remoteLibrary, archivePath, opts.identity, {
      onSpawn: (child) => {
        activeChild = child;
      },
    });
    activeChild = null;
    extractArchive(archivePath, extractedDir);

    const summary = applySyncedLibrary({
      extractedDir,
      localLibrary: opts.localLibrary,
      addOnly: opts.addOnly,
      prune: opts.prune,
      syncGlobal: opts.syncGlobal,
      dryRun: opts.dryRun,
    });

    const prefix = opts.dryRun ? '[预览] ' : '';
    console.log(`${prefix}本机库路径: ${opts.localLibrary}`);
    console.log(
      `${prefix}同步结果: 新增 ${summary.added.length} 个，更新 ${summary.updated.length} 个，` +
        (opts.addOnly ? `跳过已有差异 ${summary.skipped.length} 个，` : '') +
        `无变化 ${summary.unchanged.length} 个` +
        (opts.prune ? `，清理 ${summary.pruned.length} 个` : '')
    );
    if (summary.added.length > 0) console.log(`  新增: ${summary.added.join(', ')}`);
    if (summary.updated.length > 0) {
      console.log(`  更新: ${summary.updated.join(', ')}`);
      if (!opts.dryRun) {
        for (const name of summary.updated) {
          const trashPath = summary.replacedTrashPaths[name];
          if (trashPath) {
            // Explicitly show recycle bin path for overwritten skills (v1.0.0 review C-1)
            console.log(`  ${name}: 旧版本已移入回收站：${trashPath}`);
          }
        }
      }
    }
    if (summary.skipped.length > 0) console.log(`  跳过: ${summary.skipped.join(', ')}`);
    if (summary.pruned.length > 0) console.log(`  移入回收站: ${summary.pruned.join(', ')}`);
    if (summary.pruneFailed.length > 0) {
      for (const item of summary.pruneFailed) {
        console.error(`  警告: 清理 ${item.name} 失败（已保留未删除）: ${item.error}`);
      }
    }
    if (summary.pruneCliMissing) {
      console.error('  警告: 未找到 orca-skill CLI，--prune 仅移除了库目录，未自动清理工作区/全局链接。');
    }
    if (summary.metaUpdated) console.log(`  分类/标签 (meta.json): 已同步`);

    const cliScript = resolveLocalCliPath(opts.localLibrary);
    if (!opts.dryRun && cliScript) {
      const shouldRunGlobalSync =
        opts.syncGlobal ||
        (summary.localGlobalCategories.length > 0 &&
          (summary.added.length > 0 || summary.pruned.length > 0 || summary.metaUpdated));
      // Run local `global sync` when --sync-global is passed or globalCategories are affected (v1.0.0 review C-3)
      if (shouldRunGlobalSync) {
        const globalRes = spawnSync(
          process.execPath,
          [cliScript, 'global', 'sync', '--library', opts.localLibrary, '--json'],
          { shell: false, windowsHide: true, encoding: 'utf8' }
        );
        if (globalRes.status === 0) {
          console.log('  本机全局分类: 已自动执行 global sync');
        } else {
          // Surface global sync failure instead of silently ignoring it (v1.0.0 review C-8)
          console.error(`  警告: 本机全局分类同步 (global sync) 失败: ${formatCliError(globalRes)}`);
        }
      }
      if (summary.updated.length > 0) {
        const resyncRes = spawnSync(
          process.execPath,
          [cliScript, 'resync', '--library', opts.localLibrary, '--json', '--', ...summary.updated],
          { shell: false, windowsHide: true, encoding: 'utf8' }
        );
        if (resyncRes.status === 0) {
          console.log(`  镜像副本: 已自动刷新 ${summary.updated.length} 个已更新 skill 的工作区/全局镜像`);
        } else {
          // Surface resync failure instead of silently ignoring it (v1.0.0 review C-8)
          console.error(`  警告: 刷新镜像副本 (resync) 失败: ${formatCliError(resyncRes)}`);
        }
      }
    }
    if (!opts.syncGlobal && summary.serverGlobalCategories.length > 0) {
      console.log(
        `  提示: 服务器设置了全局分类 (${summary.serverGlobalCategories.join(', ')})，` +
          '本机默认未自动应用；如需同步全局分类，请加 --sync-global。'
      );
    }
    if (!opts.dryRun) {
      console.log('完成！在 Orca 的 Skill Loadout 面板中点「刷新」即可看到最新列表。');
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    cleanupTrackedTempPaths();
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
