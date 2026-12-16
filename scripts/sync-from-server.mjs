#!/usr/bin/env node
/**
 * Sync skills/ and meta.json from a remote Linux/macOS server's ~/.orca-skill-library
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

function usage() {
  console.log(`Usage: node scripts/sync-from-server.mjs <user@host> [options]

Pulls skills/ and meta.json from a remote server's skill library into your local library.

Options:
  --server <user@host>     SSH target (or positional arg, or env ORCA_SKILL_SYNC_SERVER)
  --identity <path>        Optional SSH private key path (passed to ssh -i)
  --remote-library <path>  Remote library path (default: ~/.orca-skill-library)
  --local-library <path>   Local library path (default: $ORCA_SKILL_LIBRARY or ~/.orca-skill-library)
  --prune                  Remove local skills that do not exist on the server
  --sync-global            Also copy server globalCategories into local meta.json
  --dry-run                Preview changes without modifying local files
  -h, --help               Show this help

Examples:
  node scripts/sync-from-server.mjs klaycuwy@100.119.10.86
  node scripts/sync-from-server.mjs klaycuwy@100.119.10.86 --dry-run
  node scripts/sync-from-server.mjs klaycuwy@100.119.10.86 --sync-global`);
}

function expandLocalHome(rawPath) {
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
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

/** Deterministic content digest of a skill folder to detect whether anything changed. */
function hashSkillDir(dirPath) {
  const hash = crypto.createHash('sha256');
  function walk(cur, rel) {
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of entries) {
      if (d.name === '.orca-skill-managed.json') continue;
      const full = path.join(cur, d.name);
      const nextRel = rel ? `${rel}/${d.name}` : d.name;
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        hash.update(`L:${nextRel}:${fs.readlinkSync(full)}\n`);
      } else if (lst.isDirectory()) {
        hash.update(`D:${nextRel}\n`);
        walk(full, nextRel);
      } else if (lst.isFile()) {
        hash.update(`F:${nextRel}:${lst.size}:`);
        hash.update(fs.readFileSync(full));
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
    if (d.name.startsWith('.')) continue;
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
 * Merges extracted server library (`skills/` and optional `meta.json`) into `localLibrary`.
 * Never touches `workspaces.json` or `bin/`.
 */
export function applySyncedLibrary({
  extractedDir,
  localLibrary,
  prune = false,
  syncGlobal = false,
  dryRun = false,
}) {
  const remoteSkillsDir = path.join(extractedDir, 'skills');
  const localSkillsDir = path.join(localLibrary, 'skills');
  const remoteNames = listValidSkillNames(remoteSkillsDir);
  const remoteSet = new Set(remoteNames);
  const localNames = listValidSkillNames(localSkillsDir);

  const added = [];
  const updated = [];
  const unchanged = [];
  const pruned = [];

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
        copyDirClean(srcSkill, tmp);
        fs.renameSync(tmp, dstSkill);
      }
      continue;
    }

    if (hashSkillDir(srcSkill) === hashSkillDir(dstSkill)) {
      unchanged.push(name);
      continue;
    }

    updated.push(name);
    if (!dryRun) {
      const rand = crypto.randomBytes(4).toString('hex');
      const tmpNew = path.join(localSkillsDir, `.sync-new-${name}-${rand}`);
      const tmpOld = path.join(localSkillsDir, `.sync-old-${name}-${rand}`);
      copyDirClean(srcSkill, tmpNew);
      fs.renameSync(dstSkill, tmpOld);
      try {
        fs.renameSync(tmpNew, dstSkill);
      } catch (err) {
        try {
          if (!fs.existsSync(dstSkill)) fs.renameSync(tmpOld, dstSkill);
        } catch {
          // ignore rollback error
        }
        fs.rmSync(tmpNew, { recursive: true, force: true });
        throw err;
      }
      fs.rmSync(tmpOld, { recursive: true, force: true });
    }
  }

  if (prune) {
    for (const name of localNames) {
      if (!remoteSet.has(name)) {
        pruned.push(name);
        if (!dryRun) {
          fs.rmSync(path.join(localSkillsDir, name), { recursive: true, force: true });
        }
      }
    }
  }

  // Merge meta.json (categories/tags & source metadata)
  const remoteMeta = readJsonSafe(path.join(extractedDir, 'meta.json'));
  const localMetaPath = path.join(localLibrary, 'meta.json');
  const localMeta = readJsonSafe(localMetaPath) || { version: 1, skills: {} };
  const serverGlobalCategories = Array.isArray(remoteMeta?.globalCategories)
    ? remoteMeta.globalCategories.filter((c) => typeof c === 'string')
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
        mergedSkills[name] = remoteSkillsMeta[name];
      }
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
    unchanged,
    pruned,
    metaUpdated,
    serverGlobalCategories,
    syncGlobal,
    dryRun,
  };
}

function downloadArchiveViaSsh(server, remoteLibrary, archivePath, identityPath) {
  const remoteDirExpr = remoteShellPath(remoteLibrary);
  const remoteCmd = [
    `LIB=${remoteDirExpr}`,
    `if [ ! -d "$LIB/skills" ]; then echo "Remote library skills directory not found: $LIB/skills" >&2; exit 2; fi`,
    `if [ -f "$LIB/meta.json" ]; then tar -C "$LIB" -czf - skills meta.json; else tar -C "$LIB" -czf - skills; fi`,
  ].join('; ');

  const sshArgs = [];
  if (identityPath) sshArgs.push('-i', identityPath);
  sshArgs.push(server, remoteCmd);

  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(archivePath);
    const child = spawn('ssh', sshArgs, {
      shell: false,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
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
  const res = spawnSync('tar', ['-xzf', archivePath, '-C', destDir], {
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

function parseArgs(argv) {
  const opts = {
    server: process.env.ORCA_SKILL_SYNC_SERVER || '',
    identity: '',
    remoteLibrary: '~/.orca-skill-library',
    localLibrary: process.env.ORCA_SKILL_LIBRARY || path.join(os.homedir(), '.orca-skill-library'),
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
    console.error('error: missing server address (e.g. klaycuwy@100.119.10.86). Use --help for usage.');
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(opts.localLibrary, { recursive: true });
  const tempRoot = fs.mkdtempSync(path.join(opts.localLibrary, '.sync-tmp-'));
  const archivePath = path.join(tempRoot, 'library.tar.gz');
  const extractedDir = path.join(tempRoot, 'extracted');

  try {
    console.log(`正在从 ${opts.server}:${opts.remoteLibrary} 拉取 skill 库...`);
    await downloadArchiveViaSsh(opts.server, opts.remoteLibrary, archivePath, opts.identity);
    extractArchive(archivePath, extractedDir);

    const summary = applySyncedLibrary({
      extractedDir,
      localLibrary: opts.localLibrary,
      prune: opts.prune,
      syncGlobal: opts.syncGlobal,
      dryRun: opts.dryRun,
    });

    const prefix = opts.dryRun ? '[预览] ' : '';
    console.log(`${prefix}本机库路径: ${opts.localLibrary}`);
    console.log(
      `${prefix}同步结果: 新增 ${summary.added.length} 个，更新 ${summary.updated.length} 个，无变化 ${summary.unchanged.length} 个` +
        (opts.prune ? `，清理 ${summary.pruned.length} 个` : '')
    );
    if (summary.added.length > 0) console.log(`  新增: ${summary.added.join(', ')}`);
    if (summary.updated.length > 0) console.log(`  更新: ${summary.updated.join(', ')}`);
    if (summary.pruned.length > 0) console.log(`  清理: ${summary.pruned.join(', ')}`);
    if (summary.metaUpdated) console.log(`  分类/标签 (meta.json): 已同步`);
    if (!opts.syncGlobal && summary.serverGlobalCategories.length > 0) {
      console.log(
        `  提示: 服务器设置了全局分类 (${summary.serverGlobalCategories.join(', ')})，` +
          '本机默认未自动应用；如需同步全局分类，请加 --sync-global。'
      );
    }
    if (!opts.dryRun) {
      console.log('完成！在 Orca 的 Loadout 面板中点「刷新」即可看到最新列表。');
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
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
