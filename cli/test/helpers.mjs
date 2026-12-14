import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const CLI_PATH = path.resolve(__dirname, '..', 'orca-skill.mjs');

export function makeTempRoot(prefix = 'orca-skill-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanupDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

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
