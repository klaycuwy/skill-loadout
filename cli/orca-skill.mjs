#!/usr/bin/env node
/**
 * orca-skill: Server-side CLI to manage workspace skill symlinks across
 * Claude Code, Codex, Antigravity, and CodeBuddy from a shared library.
 *
 * Zero external dependencies — Node.js built-ins only (Node 24+).
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const CLI_VERSION = '0.1.0';
export const RECORD_FILENAME = '.orca-skills.json';
export const RECORD_VERSION = 1;
export const SKILL_FILENAME = 'SKILL.md';

export const IMPORT_MAX_FILES = 2000;
export const IMPORT_MAX_BYTES = 50 * 1024 * 1024; // 50 MiB

export const GIT_EXCLUDE_BEGIN = '# >>> orca-skill (managed)';
export const GIT_EXCLUDE_END = '# <<< orca-skill (managed)';

/**
 * Single editable table of target project-level skill directories.
 */
export const TARGETS = Object.freeze([
  Object.freeze({ id: 'claude', dir: '.claude/skills', agents: Object.freeze(['Claude Code']) }),
  Object.freeze({ id: 'agents', dir: '.agents/skills', agents: Object.freeze(['Codex', 'Antigravity']) }),
  Object.freeze({ id: 'codebuddy', dir: '.codebuddy/skills', agents: Object.freeze(['CodeBuddy']) }),
]);

export const EXIT_CODES = Object.freeze({
  OK: 0,
  USAGE: 1,
  PARTIAL: 2,
  NOT_FOUND: 3,
  FAILURE: 4,
});

const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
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

/**
 * Resolve a path to its canonical form by calling realpathSync on the deepest
 * existing ancestor and joining the remaining segments.
 */
export function canonicalPath(inputPath) {
  const abs = path.resolve(expandHome(inputPath));
  try {
    return fs.realpathSync(abs);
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
        const realBase = fs.realpathSync(cur);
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
  return SKILL_NAME_RE.test(name);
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
    return { ok: true, workspace: fs.realpathSync(abs) };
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
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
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
// SKILL.md YAML frontmatter parser (tolerant, zero dependencies)
// ---------------------------------------------------------------------------

function unquoteYamlScalar(raw) {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    let out = '';
    for (let i = 1; i < s.length - 1; i++) {
      if (s[i] === '\\' && i + 1 < s.length - 1) {
        const next = s[i + 1];
        if (next === 'n') { out += '\n'; i++; }
        else if (next === 'r') { out += '\r'; i++; }
        else if (next === 't') { out += '\t'; i++; }
        else if (next === '"') { out += '"'; i++; }
        else if (next === '\\') { out += '\\'; i++; }
        else { out += next; i++; }
      } else {
        out += s[i];
      }
    }
    return out;
  }
  // Strip inline comment preceded by whitespace on unquoted scalar
  const commentIdx = s.search(/\s+#/);
  return (commentIdx >= 0 ? s.slice(0, commentIdx) : s).trim();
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

    // Plain or quoted value (possibly with indented continuation lines for plain scalars)
    if (rest.length > 0) {
      let value = unquoteYamlScalar(rest);
      const isQuoted = (rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"));
      if (!isQuoted) {
        const cont = [value];
        while (i < fmLines.length && /^\s+\S/.test(fmLines[i])) {
          cont.push(fmLines[i].trim());
          i++;
        }
        value = cont.join(' ');
      }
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
// Workspace record (.orca-skills.json)
// ---------------------------------------------------------------------------

function getRecordPath(workspace) {
  return path.join(workspace, RECORD_FILENAME);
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
        record: { version: RECORD_VERSION, enabled: [] },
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

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    parsed.version !== RECORD_VERSION ||
    !Array.isArray(parsed.enabled) ||
    !parsed.enabled.every((x) => typeof x === 'string')
  ) {
    return {
      ok: false,
      error: makeError(
        'INVALID_RECORD',
        `Invalid schema in ${recordPath}: expected { "version": ${RECORD_VERSION}, "enabled": string[] }`,
        { path: recordPath }
      ),
    };
  }

  const normalized = Array.from(new Set(parsed.enabled)).sort(cmpAscii);
  return {
    ok: true,
    exists: true,
    path: recordPath,
    record: { version: RECORD_VERSION, enabled: normalized },
  };
}

function writeRecord(workspace, enabledList) {
  const recordPath = getRecordPath(workspace);
  const sorted = Array.from(new Set(enabledList)).sort(cmpAscii);
  const record = { version: RECORD_VERSION, enabled: sorted };
  writeFileAtomic(recordPath, JSON.stringify(record, null, 2) + '\n');
  return { path: recordPath, exists: true, ...record };
}

// ---------------------------------------------------------------------------
// Symlink inspection & ownership checks
// ---------------------------------------------------------------------------

/**
 * Inspect a single target link path for a given skill name.
 *
 * Returns:
 *   {
 *     status: 'linked' | 'missing' | 'conflict' | 'broken',
 *     owned: boolean,       // true iff this is a symlink pointing to expectedSkillDir
 *     path: string,         // absolute link path in workspace
 *     target?: string,      // raw symlink target if symlink
 *     detail?: string,      // explanation for conflict or broken
 *   }
 */
function inspectLink(workspace, libraryRoot, targetDir, skillName) {
  const linkPath = path.join(workspace, targetDir, skillName);
  const expectedTarget = canonicalPath(getExpectedSkillDir(libraryRoot, skillName));

  let lstat;
  try {
    lstat = fs.lstatSync(linkPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: 'missing', owned: false, path: linkPath };
    }
    if (err && err.code === 'ENOTDIR') {
      return {
        status: 'conflict',
        owned: false,
        path: linkPath,
        detail: 'parent path component is not a directory',
      };
    }
    throw err;
  }

  if (!lstat.isSymbolicLink()) {
    const kind = lstat.isDirectory() ? 'existing directory' : lstat.isFile() ? 'existing file' : 'existing non-symlink entry';
    return { status: 'conflict', owned: false, path: linkPath, detail: kind };
  }

  const rawTarget = fs.readlinkSync(linkPath);
  const resolvedLexical = canonicalPath(path.resolve(path.dirname(linkPath), rawTarget));

  // Try resolving the symlink target on disk
  let targetStat;
  try {
    targetStat = fs.statSync(linkPath);
  } catch {
    // Dangling / broken symlink (ENOENT or ELOOP)
    if (resolvedLexical === expectedTarget) {
      return {
        status: 'broken',
        owned: true,
        path: linkPath,
        target: rawTarget,
        detail: 'dangling symlink to library skill',
      };
    }
    return {
      status: 'conflict',
      owned: false,
      path: linkPath,
      target: rawTarget,
      detail: 'foreign broken symlink',
    };
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(linkPath);
  } catch {
    realTarget = resolvedLexical;
  }

  if (realTarget === expectedTarget) {
    if (!targetStat.isDirectory()) {
      return {
        status: 'broken',
        owned: true,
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
          path: linkPath,
          target: rawTarget,
          detail: 'library skill missing SKILL.md',
        };
      }
    } catch {
      return {
        status: 'broken',
        owned: true,
        path: linkPath,
        target: rawTarget,
        detail: 'library skill missing SKILL.md',
      };
    }
    return { status: 'linked', owned: true, path: linkPath, target: rawTarget };
  }

  return {
    status: 'conflict',
    owned: false,
    path: linkPath,
    target: rawTarget,
    detail: 'foreign symlink',
  };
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
  const libSkillsPrefix = canonicalPath(getLibrarySkillsDir(libraryRoot)) + path.sep;
  const resolvedLexical = canonicalPath(path.resolve(path.dirname(entryPath), rawTarget));

  let broken = false;
  let realTarget = resolvedLexical;
  try {
    fs.statSync(entryPath);
    realTarget = fs.realpathSync(entryPath);
  } catch {
    broken = true;
  }

  const targetToCheck = broken ? resolvedLexical : realTarget;
  if (targetToCheck.startsWith(libSkillsPrefix)) {
    return { isLibraryLink: true, broken, target: rawTarget, resolvedTarget: targetToCheck };
  }
  return { isLibraryLink: false, broken, target: rawTarget };
}

function serializeLinkInfo(info, action) {
  const obj = { status: info.status, path: info.path };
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
    }).trim();
  } catch {
    return null;
  }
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

  // Collect every symlink we own across all target folders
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
      const fullPath = path.join(dirPath, d.name);
      const check = isSymlinkIntoLibrary(fullPath, libraryRoot);
      if (check.isLibraryLink) {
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

  const managedBlock = [GIT_EXCLUDE_BEGIN, ...entries, GIT_EXCLUDE_END].join('\n');

  const lines = existing === '' ? [] : existing.split(/\r?\n/);
  // Remove single trailing empty element produced by trailing newline
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const beginIdx = lines.indexOf(GIT_EXCLUDE_BEGIN);
  const endIdx = beginIdx >= 0 ? lines.indexOf(GIT_EXCLUDE_END, beginIdx + 1) : -1;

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

function cmdList({ workspace, library }) {
  const rec = readRecord(workspace);
  if (!rec.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'list',
        workspace,
        library,
        targets: TARGETS,
        skills: [],
        missingFromLibrary: [],
        errors: [rec.error],
      },
    };
  }

  const enabledSet = new Set(rec.record.enabled);
  const libSkills = readLibrarySkills(library);
  const sortedNames = Array.from(libSkills.keys()).sort(cmpAscii);

  const skills = sortedNames.map((name) => {
    const meta = libSkills.get(name);
    const links = {};
    for (const target of TARGETS) {
      links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target.dir, name));
    }
    return {
      name: meta.name,
      displayName: meta.displayName,
      description: meta.description,
      path: meta.path,
      enabled: enabledSet.has(name),
      links,
    };
  });

  const missingFromLibrary = rec.record.enabled
    .filter((name) => !libSkills.has(name))
    .map((name) => {
      const links = {};
      for (const target of TARGETS) {
        links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target.dir, name));
      }
      return {
        name,
        enabled: true,
        links,
      };
    });

  return {
    exitCode: EXIT_CODES.OK,
    payload: {
      ok: true,
      command: 'list',
      workspace,
      library,
      targets: TARGETS,
      record: {
        path: rec.path,
        exists: rec.exists,
        version: rec.record.version,
        enabled: rec.record.enabled,
      },
      skills,
      missingFromLibrary,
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
      c === 'IO_ERROR' ||
      c === 'GIT_EXCLUDE_ERROR' ||
      c === 'WORKSPACE_ACCESS_ERROR'
    ) {
      return EXIT_CODES.FAILURE;
    }
  }
  if (codes.has('SKILL_NOT_FOUND') || codes.has('SOURCE_NOT_FOUND') || codes.has('WORKSPACE_NOT_FOUND')) {
    return EXIT_CODES.NOT_FOUND;
  }
  if (codes.has('INVALID_NAME') || codes.has('USAGE_ERROR') || codes.has('UNKNOWN_FLAG') || codes.has('CONFLICTING_FLAGS')) {
    return EXIT_CODES.USAGE;
  }
  if (codes.has('LINK_CONFLICT')) {
    return EXIT_CODES.PARTIAL;
  }
  return EXIT_CODES.FAILURE;
}

function cmdEnable({ workspace, library, names }) {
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

  const enabledSet = new Set(rec.record.enabled);
  const errors = [];
  const results = [];
  const seen = new Set();
  let mutatedRecord = false;

  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);

    if (!isValidSkillName(name)) {
      const err = makeError(
        'INVALID_NAME',
        `Invalid skill name "${name}": must match ${SKILL_NAME_RE} without path separators or ".."`,
        { name }
      );
      errors.push(err);
      results.push({ name, ok: false, enabled: enabledSet.has(name), links: {} });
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
      results.push({ name, ok: false, enabled: enabledSet.has(name), links: {} });
      continue;
    }

    const expectedTarget = canonicalPath(getExpectedSkillDir(library, name));
    const links = {};
    let skillHadError = false;

    for (const target of TARGETS) {
      const targetDirAbs = path.join(workspace, target.dir);
      const info = inspectLink(workspace, library, target.dir, name);

      if (info.status === 'linked') {
        links[target.dir] = serializeLinkInfo(info, 'unchanged');
        continue;
      }

      if (info.status === 'missing') {
        try {
          fs.mkdirSync(targetDirAbs, { recursive: true });
          fs.symlinkSync(expectedTarget, info.path, 'dir');
          links[target.dir] = serializeLinkInfo(
            { status: 'linked', owned: true, path: info.path, target: expectedTarget },
            'created'
          );
        } catch (err) {
          skillHadError = true;
          const isConflict = err && (err.code === 'EEXIST' || err.code === 'ENOTDIR');
          const code = isConflict ? 'LINK_CONFLICT' : 'IO_ERROR';
          errors.push(
            makeError(code, `Failed to link ${name} at ${info.path}: ${err.message}`, {
              name,
              path: info.path,
            })
          );
          links[target.dir] = serializeLinkInfo(
            { status: 'conflict', owned: false, path: info.path, detail: err.message },
            'conflict'
          );
        }
        continue;
      }

      // Conflict (real file/dir or foreign symlink) or unexpected broken state: NEVER touch
      skillHadError = true;
      errors.push(
        makeError(
          'LINK_CONFLICT',
          `Conflict at ${info.path} (${info.detail || info.status}); left untouched`,
          { name, path: info.path }
        )
      );
      links[target.dir] = serializeLinkInfo(info, 'conflict');
    }

    enabledSet.add(name);
    mutatedRecord = true;
    results.push({ name, ok: !skillHadError, enabled: true, links });
  }

  let savedRecord = {
    path: rec.path,
    exists: rec.exists,
    version: rec.record.version,
    enabled: rec.record.enabled,
  };
  let gitExclude = { updated: false, path: null, entries: [] };

  if (mutatedRecord) {
    try {
      savedRecord = writeRecord(workspace, Array.from(enabledSet));
    } catch (err) {
      errors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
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

function cmdDisable({ workspace, library, names }) {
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

  const enabledSet = new Set(rec.record.enabled);
  const errors = [];
  const results = [];
  const seen = new Set();
  let processedAnyValid = false;

  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);

    if (!isValidSkillName(name)) {
      errors.push(
        makeError(
          'INVALID_NAME',
          `Invalid skill name "${name}": must match ${SKILL_NAME_RE} without path separators or ".."`,
          { name }
        )
      );
      results.push({ name, ok: false, wasEnabled: enabledSet.has(name), enabled: enabledSet.has(name), links: {} });
      continue;
    }

    processedAnyValid = true;
    const wasEnabled = enabledSet.has(name);
    const links = {};
    let skillHadError = false;

    for (const target of TARGETS) {
      const info = inspectLink(workspace, library, target.dir, name);

      if (info.status === 'missing') {
        links[target.dir] = serializeLinkInfo(info, 'absent');
        continue;
      }

      // ONLY unlink if it is OUR symlink resolving to <lib>/skills/<name>
      if (info.owned && (info.status === 'linked' || info.status === 'broken')) {
        try {
          // Double-check lstat is symlink right before unlink; never unlink library contents
          const lst = fs.lstatSync(info.path);
          if (!lst.isSymbolicLink()) {
            throw new Error('target changed to non-symlink');
          }
          fs.unlinkSync(info.path);
          links[target.dir] = serializeLinkInfo({ status: 'missing', owned: false, path: info.path }, 'removed');
        } catch (err) {
          skillHadError = true;
          errors.push(makeError('IO_ERROR', `Failed to remove symlink ${info.path}: ${err.message}`, { name, path: info.path }));
          links[target.dir] = serializeLinkInfo(info, 'error');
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

    enabledSet.delete(name);
    results.push({ name, ok: !skillHadError, wasEnabled, enabled: false, links });
  }

  let savedRecord = {
    path: rec.path,
    exists: rec.exists,
    version: rec.record.version,
    enabled: Array.from(enabledSet).sort(cmpAscii),
  };
  let gitExclude = { updated: false, path: null, entries: [] };

  if (processedAnyValid) {
    if (rec.exists || rec.record.enabled.length !== enabledSet.size) {
      try {
        savedRecord = writeRecord(workspace, Array.from(enabledSet));
      } catch (err) {
        errors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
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

function isPathInside(rootReal, candidateReal) {
  return candidateReal === rootReal || candidateReal.startsWith(rootReal + path.sep);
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

function cmdImport({ workspace, library, sourcePath, explicitName, replace }) {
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
            `Invalid skill name "${skillName}": must match ${SKILL_NAME_RE} without path separators or ".."`,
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
        fs.symlinkSync(entry.linkTarget, outPath);
      }
    }

    if (destExists) {
      const trashRoot = path.join(library, '.trash');
      fs.mkdirSync(trashRoot, { recursive: true });
      const ts = formatTimestamp();
      let candidateTrash = path.join(trashRoot, `${skillName}-${ts}`);
      if (fs.existsSync(candidateTrash)) {
        candidateTrash = path.join(trashRoot, `${skillName}-${ts}-${crypto.randomBytes(3).toString('hex')}`);
      }
      fs.renameSync(destDir, candidateTrash);
      trashedPath = candidateTrash;
    }

    try {
      fs.renameSync(stagingDir, destDir);
    } catch (renameErr) {
      // Roll back trash move if final rename fails
      if (trashedPath && !fs.existsSync(destDir)) {
        try {
          fs.renameSync(trashedPath, destDir);
        } catch {
          // ignore rollback error
        }
      }
      throw renameErr;
    }
  } catch (err) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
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
        errors: [makeError('IO_ERROR', `Failed to import skill "${skillName}": ${err.message}`, { name: skillName, path: destDir })],
      },
    };
  }

  return {
    exitCode: EXIT_CODES.OK,
    payload: {
      ok: true,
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
      errors: [],
    },
  };
}

// ---------------------------------------------------------------------------
// Doctor command
// ---------------------------------------------------------------------------

function scanDoctorIssues(workspace, library, record) {
  const libSkills = readLibrarySkills(library);
  const enabledSet = new Set(record.enabled);
  const issues = [];

  // 1. Check every skill listed in record.enabled
  for (const name of record.enabled) {
    const inLibrary = libSkills.has(name);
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
      const info = inspectLink(workspace, library, target.dir, name);
      if (inLibrary) {
        if (info.status === 'linked') continue;
        if (info.status === 'missing') {
          issues.push({
            type: 'missing_link',
            code: 'MISSING_LINK',
            name,
            target: target.dir,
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
            path: info.path,
            message: `Broken library symlink for "${name}" at ${info.path} (${info.detail || 'broken'})`,
            fixable: info.owned,
          });
        } else if (info.status === 'conflict') {
          issues.push({
            type: 'conflict',
            code: 'LINK_CONFLICT',
            name,
            target: target.dir,
            path: info.path,
            message: `Conflict for "${name}" at ${info.path} (${info.detail || 'conflict'})`,
            fixable: false,
          });
        }
      } else {
        // Skill missing from library: report dangling/conflict links if any
        if (info.status === 'broken') {
          issues.push({
            type: 'broken_link',
            code: 'BROKEN_LINK',
            name,
            target: target.dir,
            path: info.path,
            message: `Broken symlink for removed skill "${name}" at ${info.path}`,
            fixable: false,
          });
        } else if (info.status === 'conflict') {
          issues.push({
            type: 'conflict',
            code: 'LINK_CONFLICT',
            name,
            target: target.dir,
            path: info.path,
            message: `Conflict for "${name}" at ${info.path} (${info.detail || 'conflict'})`,
            fixable: false,
          });
        }
      }
    }
  }

  // 2. Scan target directories for OUR symlinks not listed in record.enabled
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
      if (enabledSet.has(d.name)) continue;
      const fullPath = path.join(dirPath, d.name);
      const check = isSymlinkIntoLibrary(fullPath, library);
      if (!check.isLibraryLink) continue;

      if (check.broken) {
        issues.push({
          type: 'broken_link',
          code: 'BROKEN_LINK',
          name: d.name,
          target: target.dir,
          path: fullPath,
          message: `Broken unrecorded library symlink at ${fullPath}`,
          fixable: true,
        });
      } else {
        issues.push({
          type: 'unrecorded_link',
          code: 'UNRECORDED_LINK',
          name: d.name,
          target: target.dir,
          path: fullPath,
          message: `Library symlink at ${fullPath} is not listed in ${RECORD_FILENAME}`,
          fixable: true,
        });
      }
    }
  }

  return issues;
}

function cmdDoctor({ workspace, library, fix }) {
  const rec = readRecord(workspace);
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

  const fixed = [];
  const runtimeErrors = [];
  let gitExclude = { updated: false, path: null, entries: [] };

  if (fix) {
    const initialIssues = scanDoctorIssues(workspace, library, rec.record);
    for (const issue of initialIssues) {
      if (!issue.fixable) continue;
      if (issue.type === 'missing_link') {
        const expectedTarget = canonicalPath(getExpectedSkillDir(library, issue.name));
        try {
          fs.mkdirSync(path.dirname(issue.path), { recursive: true });
          fs.symlinkSync(expectedTarget, issue.path, 'dir');
          fixed.push({
            action: 'created_link',
            name: issue.name,
            target: issue.target,
            path: issue.path,
          });
        } catch (err) {
          runtimeErrors.push(makeError('IO_ERROR', `Failed to create symlink ${issue.path}: ${err.message}`, { name: issue.name, path: issue.path }));
        }
      } else if (issue.type === 'unrecorded_link' || issue.type === 'broken_link') {
        // Double check it is still our symlink before unlinking
        const check = isSymlinkIntoLibrary(issue.path, library);
        if (check.isLibraryLink) {
          try {
            fs.unlinkSync(issue.path);
            fixed.push({
              action: 'removed_link',
              name: issue.name,
              target: issue.target,
              path: issue.path,
            });
          } catch (err) {
            runtimeErrors.push(makeError('IO_ERROR', `Failed to remove symlink ${issue.path}: ${err.message}`, { name: issue.name, path: issue.path }));
          }
        }
      }
    }

    try {
      gitExclude = updateGitExclude(workspace, library);
    } catch (err) {
      runtimeErrors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude: ${err.message}`));
    }
  }

  const remainingIssues = scanDoctorIssues(workspace, library, rec.record);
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

  return {
    exitCode,
    payload: {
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
      issues: remainingIssues.map(({ code: _code, ...rest }) => rest),
      fixed,
      gitExclude,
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
    name: undefined,
    replace: false,
    fix: false,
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
    if (arg === '--replace') {
      opts.replace = true;
      continue;
    }
    if (arg === '--fix') {
      opts.fix = true;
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
  const targetList = TARGETS.map((t) => `${t.dir} (${t.agents.join(', ')})`).join(', ');
  return [
    `orca-skill ${CLI_VERSION} — manage workspace skill symlinks across AI agents`,
    '',
    'Usage:',
    '  orca-skill [global-options] <command> [args]',
    '',
    'Commands:',
    '  list                                List library skills and workspace status',
    '  enable <name...>                    Enable skill(s) in the workspace',
    '  disable <name...>                   Disable skill(s) in the workspace',
    '  import <path> [--name <n>] [--replace]  Import a skill folder into the library',
    '  doctor [--fix]                      Check (and optionally fix) workspace links',
    '',
    'Global options:',
    '  --workspace <path>                  Target workspace directory (default: cwd)',
    '  --library <path>                    Override ORCA_SKILL_LIBRARY (~/.orca-skill-library)',
    '  --json                              Output single JSON document on stdout',
    '  --frame <nonce>                     Output base64-framed JSON (<=64 char lines)',
    '  -h, --help                          Show this help message',
    '  -v, --version                       Show version',
    '',
    `Targets: ${targetList}`,
    'Exit codes: 0 ok, 1 usage error, 2 partial/conflicts, 3 not found, 4 other failure',
  ].join('\n');
}

function formatHuman(payload) {
  const lines = [];
  const cmd = payload.command;

  if (cmd === 'list') {
    lines.push(`Workspace: ${payload.workspace}`);
    lines.push(`Library:   ${payload.library}`);
    if (payload.skills.length === 0) {
      lines.push('No skills in library.');
    } else {
      for (const s of payload.skills) {
        const mark = s.enabled ? '[on] ' : '[off]';
        const linkSummary = TARGETS.map((t) => `${t.id}:${s.links[t.dir].status}`).join(' ');
        const desc = s.description ? ` — ${s.description}` : '';
        lines.push(`${mark} ${s.name} (${linkSummary})${desc}`);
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
  } else if (cmd === 'import') {
    if (payload.ok) {
      const replacedMsg = payload.replaced ? ` (previous copy moved to ${payload.trashedPath})` : '';
      lines.push(
        `Imported "${payload.name}" -> ${payload.destination} (${payload.fileCount} files, ${payload.totalBytes} bytes)${replacedMsg}`
      );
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

export function encodeFramedOutput(payload, nonce, exitCode) {
  const jsonStr = JSON.stringify(payload);
  const b64 = Buffer.from(jsonStr, 'utf8').toString('base64');
  const chunks = b64.match(/.{1,64}/g) || [];
  return [`ORCA-SKILL-BEGIN ${nonce}`, ...chunks, `ORCA-SKILL-END ${nonce} ${exitCode}`].join('\n') + '\n';
}

function emitOutput(opts, payload, exitCode) {
  if (opts.frame !== null) {
    // Single write to stdout; nothing on stderr so PTY stream stays intact
    process.stdout.write(encodeFramedOutput(payload, opts.frame, exitCode));
    return;
  }
  if (opts.json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return;
  }
  const text = formatHuman(payload);
  if (text.length > 0) {
    if (exitCode === EXIT_CODES.OK || exitCode === EXIT_CODES.PARTIAL) {
      process.stdout.write(text + '\n');
    } else {
      process.stderr.write(text + '\n');
    }
  }
}

// ---------------------------------------------------------------------------
// Main CLI entrypoint
// ---------------------------------------------------------------------------

export function runCli(argv) {
  const opts = parseArgs(argv);
  const library = resolveLibraryRoot(opts.library);

  if (opts.help && opts.frame === null && !opts.json) {
    process.stdout.write(formatUsageText() + '\n');
    return EXIT_CODES.OK;
  }
  if (opts.version && opts.frame === null && !opts.json) {
    process.stdout.write(`${CLI_VERSION}\n`);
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
      process.stdout.write(formatUsageText() + '\n');
      return EXIT_CODES.USAGE;
    }
    const payload = {
      ok: false,
      command: null,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', 'Missing command. Expected one of: list, enable, disable, import, doctor')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  const validCommands = new Set(['list', 'enable', 'disable', 'import', 'doctor']);
  if (!validCommands.has(opts.command)) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [
        makeError(
          'UNKNOWN_COMMAND',
          `Unknown command "${opts.command}". Expected one of: list, enable, disable, import, doctor`
        ),
      ],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  // Validate command-specific flags
  if (opts.command !== 'import' && (opts.replace || opts.name !== undefined)) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--name and --replace are only valid with the import command')],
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

  // Resolve workspace (required for workspace commands; best-effort for import)
  let workspace;
  if (opts.command === 'import' && !opts.workspace) {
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

  let result;
  try {
    if (opts.command === 'list') {
      result = cmdList({ workspace, library });
    } else if (opts.command === 'enable') {
      result = cmdEnable({ workspace, library, names: opts.positionals });
    } else if (opts.command === 'disable') {
      result = cmdDisable({ workspace, library, names: opts.positionals });
    } else if (opts.command === 'import') {
      result = cmdImport({
        workspace,
        library,
        sourcePath: opts.positionals[0],
        explicitName: opts.name,
        replace: opts.replace,
      });
    } else if (opts.command === 'doctor') {
      result = cmdDoctor({ workspace, library, fix: opts.fix });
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
  }

  emitOutput(opts, result.payload, result.exitCode);
  return result.exitCode;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  process.exitCode = runCli(process.argv.slice(2));
}
