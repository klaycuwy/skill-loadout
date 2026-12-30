import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  AGENTS,
  ALL_GLOBAL_TARGETS,
  EXIT_CODES,
  GLOBAL_TARGETS,
  IS_WINDOWS,
  TARGETS,
  globalTargetsFor,
} from '../constants.mjs';
import {
  canonicalPath,
  cmpAscii,
  formatTimestamp,
  isValidSkillName,
  makeError,
  normalizeAgents,
  pathsEqual,
  renameDirSync,
} from '../fs-utils.mjs';
import { parseSkillFrontmatter } from '../frontmatter.mjs';
import {
  allocateTrashPath,
  getExpectedSkillDir,
  getLibrarySkillsDir,
  getTrashRoot,
  isSkillGlobal,
  isSkillGlobalOff,
  readLibraryMeta,
  writeLibraryMeta,
  writeTrashMetaBestEffort,
} from '../library.mjs';
import { readRecord, writeRecord } from '../record.mjs';
import { readWorkspaceRegistry, sha256File, sha256String } from '../registry.mjs';
import { deleteHiddenFolder, readMirrorMarker, retiredMirrorPath } from '../mirror.mjs';
import {
  inspectLink,
  inspectManagedTargetEntry,
  realpathOrNull,
  removeManagedEntry,
} from '../links.mjs';
import { syncGlobalSkills } from '../global-sync.mjs';
import { cmdEnable } from './enable.mjs';
import { isPathInside, scanImportSource } from './import.mjs';

// ---------------------------------------------------------------------------
// Command implementations
// ---------------------------------------------------------------------------

export const LOCAL_COMMANDS = ['discover', 'ignore-local', 'import-local', 'clear-global'];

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

export function cmdLocal(ctx, command, args) {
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
