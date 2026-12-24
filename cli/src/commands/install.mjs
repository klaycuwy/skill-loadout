import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EXIT_CODES, META_VERSION, SKILL_FILENAME } from '../constants.mjs';
import {
  canonicalPath,
  cmpAscii,
  isGitMetadataEntry,
  isValidSkillName,
  makeError,
  rmDirBestEffort,
  toPosixPath,
  writeFileAtomic,
} from '../fs-utils.mjs';
import { parseSkillFrontmatter } from '../frontmatter.mjs';
import { getExpectedSkillDir, readLibraryMeta, writeLibraryMeta } from '../library.mjs';
import { cmdImport, isPathInside, scanImportSource } from './import.mjs';
import { resyncSkillMirrors } from './resync.mjs';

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

export function cmdInstallScan({ workspace, library, url }) {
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
export function resyncReplacedSkill(library, home, name) {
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

export function cmdInstallFrom({ workspace, library, home, token, names, replace }) {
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
