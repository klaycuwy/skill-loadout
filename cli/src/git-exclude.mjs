import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GIT_EXCLUDE_BEGIN, GIT_EXCLUDE_END, RECORD_FILENAME, TARGETS } from './constants.mjs';
import {
  canonicalPath,
  cmpAscii,
  pathsEqual,
  toPosixPath,
  writeFileAtomic,
} from './fs-utils.mjs';
import { inspectManagedTargetEntry } from './links.mjs';
import { isMirrorLeftover } from './mirror.mjs';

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

export function updateGitExclude(workspace, libraryRoot) {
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
