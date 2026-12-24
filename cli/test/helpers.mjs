import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const CLI_PATH = path.resolve(__dirname, '..', 'orca-skill.mjs');

export function makeTempRoot(prefix = 'orca-skill-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanupDir(dir) {
  // Windows refuses for a moment while a process that just ended still holds a file.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

// ---------------------------------------------------------------------------
// Differences between systems
// ---------------------------------------------------------------------------

export const IS_WINDOWS = process.platform === 'win32';

/** How `.claude/skills` and `.codebuddy/skills` are linked: everything is a mirror on Windows. */
export const LINK_MODE = IS_WINDOWS ? 'mirror' : 'symlink';

/** Reason to skip a test about symlinks inside a skill, or false where they can be made. */
export const NO_SYMLINKS = (() => {
  const dir = makeTempRoot('orca-symlink-probe-');
  try {
    fs.symlinkSync('target', path.join(dir, 'link'));
    return false;
  } catch (err) {
    return `this account may not create symlinks (${err.code}); on Windows turn on Developer Mode to run it`;
  } finally {
    cleanupDir(dir);
  }
})();

/** Link to a folder. A junction on Windows, which needs no permission and which the CLI also sees as a link. */
export function linkDir(target, linkPath) {
  if (IS_WINDOWS) fs.symlinkSync(path.resolve(path.dirname(linkPath), target), linkPath, 'junction');
  else fs.symlinkSync(target, linkPath, 'dir');
}

/** Where a link made by linkDir points to (Windows adds a trailing "\\" to junctions). */
export function readLinkDir(linkPath) {
  return fs.readlinkSync(linkPath).replace(/(?<=[^\\/:])[\\/]+$/, '');
}

/**
 * `.claude/skills/<name>` and `.codebuddy/skills/<name>` as this CLI makes them: a symlink to the
 * library, or a marked copy of it on Windows.
 */
export function assertManagedEntry(entry, libSkillDir = null) {
  const st = fs.lstatSync(entry);
  if (!IS_WINDOWS) {
    assert.equal(st.isSymbolicLink(), true, `${entry} is a symlink`);
    if (libSkillDir) assert.equal(fs.readlinkSync(entry), libSkillDir);
    return;
  }
  assert.equal(st.isDirectory() && !st.isSymbolicLink(), true, `${entry} is a real folder`);
  const marker = JSON.parse(fs.readFileSync(path.join(entry, '.orca-skill-managed.json'), 'utf8'));
  assert.equal(marker.skill, path.basename(entry));
  if (libSkillDir) assert.equal(marker.library, libSkillDir);
}

/** Delete one skill entry by hand, link or copy, without following a link. */
export function deleteEntry(entry) {
  if (fs.lstatSync(entry).isSymbolicLink()) fs.unlinkSync(entry);
  else fs.rmSync(entry, { recursive: true });
}

/** Identity of a file. BigInt, because NTFS ids do not fit in a Number (see emulate-ntfs-ids.mjs). */
export function fileId(file) {
  const { dev, ino } = fs.lstatSync(file, { bigint: true });
  return `${dev}:${ino}`;
}

/** Add an option to NODE_OPTIONS without losing those the tests themselves run with. */
export function nodeOptions(...added) {
  return [process.env.NODE_OPTIONS, ...added].filter(Boolean).join(' ');
}

/** `--require` for NODE_OPTIONS. "/" because a backslash inside its quotes is an escape. */
export const requireOption = (file) => `--require="${file.replaceAll('\\', '/')}"`;

/** `--import` for NODE_OPTIONS; a URL, so spaces in the path do no harm. */
export const importOption = (file) => `--import=${pathToFileURL(file).href}`;

/** Write the CommonJS stand-in for program `name`; use it through `fakeProgramsEnv(dir)`. */
export function fakeProgram(dir, name, source) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.cjs`), source);
}

export function fakeProgramsEnv(dir) {
  return { FAKE_PROGRAMS: dir, NODE_OPTIONS: nodeOptions(importOption(path.join(__dirname, 'support/fake-programs.mjs'))) };
}

/** Environment in which `os.homedir()` is `home` on every system. */
export const homeEnv = (home) => ({ HOME: home, USERPROFILE: home, ORCA_SKILL_HOME: home });

export function createSkillDir(baseDir, name, skillMdContent, extraFiles = {}) {
  const dir = path.join(baseDir, name);
  fs.mkdirSync(dir, { recursive: true });
  if (skillMdContent !== null) {
    fs.writeFileSync(path.join(dir, 'SKILL.md'), skillMdContent, 'utf8');
  }
  for (const [rel, content] of Object.entries(extraFiles)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return dir;
}

export function createLibrarySkill(libraryRoot, name, skillMdContent, extraFiles = {}) {
  return createSkillDir(path.join(libraryRoot, 'skills'), name, skillMdContent, extraFiles);
}

export function runCliProc(args, { library, cwd, home, env = {} } = {}) {
  const procEnv = {
    ...process.env,
    ...env,
  };
  if (library !== undefined) {
    procEnv.ORCA_SKILL_LIBRARY = library;
  }
  if (home !== undefined) {
    procEnv.ORCA_SKILL_HOME = home;
  } else if (procEnv.ORCA_SKILL_HOME === undefined) {
    // Isolate all tests from the real user home directory
    procEnv.ORCA_SKILL_HOME =
      library !== undefined
        ? path.join(path.dirname(library), '.test-home')
        : path.join(os.tmpdir(), 'orca-skill-test-isolated-home');
  }
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: cwd || os.tmpdir(),
    env: procEnv,
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error,
  };
}

export function runCliJson(args, opts = {}) {
  const res = runCliProc(['--json', ...args], opts);
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch (err) {
    throw new Error(`Expected valid JSON on stdout, got error ${err.message}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  }
  return { ...res, json };
}

export function parseFramedOutput(stdout, expectedNonce) {
  const lines = stdout.replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();

  const beginIdx = lines.findIndex((l) => l === `ORCA-SKILL-BEGIN ${expectedNonce}`);
  if (beginIdx === -1) {
    throw new Error(`Missing ORCA-SKILL-BEGIN ${expectedNonce} in:\n${stdout}`);
  }
  const endPrefix = `ORCA-SKILL-END ${expectedNonce} `;
  const endIdx = lines.findIndex((l, idx) => idx > beginIdx && l.startsWith(endPrefix));
  if (endIdx === -1) {
    throw new Error(`Missing ORCA-SKILL-END ${expectedNonce} <exitCode> in:\n${stdout}`);
  }

  const exitCodeStr = lines[endIdx].slice(endPrefix.length);
  const frameExitCode = Number.parseInt(exitCodeStr, 10);
  const b64Lines = lines.slice(beginIdx + 1, endIdx);
  const decodedStr = Buffer.from(b64Lines.join(''), 'base64').toString('utf8');
  const json = JSON.parse(decodedStr);
  return { lines, beginIdx, endIdx, b64Lines, frameExitCode, json };
}

export function runGit(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
