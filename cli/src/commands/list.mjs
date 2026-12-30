import {
  AGENTS,
  CLI_VERSION,
  EXIT_CODES,
  GLOBAL_TARGETS,
  TARGETS,
  globalTargetsFor,
  installedAgents,
} from '../constants.mjs';
import { cmpAscii, pathsEqual } from '../fs-utils.mjs';
import {
  countRegularFiles,
  countTrashEntries,
  getGlobalCategoriesFromMeta,
  getSkillTagsFromMeta,
  isSkillGlobal,
  isSkillGlobalOff,
  readLibraryMeta,
  readLibrarySkills,
} from '../library.mjs';
import { acquireLibraryLock, releaseLibraryLock } from '../lock.mjs';
import { readRecord } from '../record.mjs';
import { getTargetByDir, readWorkspaceRegistry, registerWorkspace } from '../registry.mjs';
import {
  dirsForAgentsIn,
  effectiveTargetMode,
  inspectGlobalLink,
  inspectLink,
  isStaleMirrorInfo,
  redundantCopies,
} from '../links.mjs';
import { serializeLinkInfo } from '../global-sync.mjs';

export function cmdList({ workspace, library, home }) {
  const rec = readRecord(workspace);
  if (!rec.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'list',
        cliVersion: CLI_VERSION,
        workspace,
        library,
        targets: TARGETS,
        agents: AGENTS,
        installedAgents: installedAgents(),
        globalCategories: [],
        skills: [],
        missingFromLibrary: [],
        errors: [rec.error],
      },
    };
  }

  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'list',
        cliVersion: CLI_VERSION,
        workspace,
        library,
        targets: TARGETS,
        agents: AGENTS,
        installedAgents: installedAgents(),
        globalCategories: [],
        skills: [],
        missingFromLibrary: [],
        errors: [metaRes.error],
      },
    };
  }

  if (rec.exists) {
    // Nearly always registered already. Otherwise wait only briefly for the lock: showing the list
    // matters more, and the next list or enable registers the workspace anyway.
    let locked = false;
    try {
      if (registerWorkspace(library, workspace, { checkOnly: true }).needsWrite) {
        locked = acquireLibraryLock(library, 250);
        if (locked) registerWorkspace(library, workspace);
      }
    } catch {
      // best-effort registry update during list
    } finally {
      if (locked) releaseLibraryLock();
    }
  }

  const enabledMap = rec.record.enabled;
  const globalCategories = getGlobalCategoriesFromMeta(metaRes.data);
  const libSkills = readLibrarySkills(library);
  const sortedNames = Array.from(libSkills.keys()).sort(cmpAscii);

  const staleMirrorSet = new Set();

  const skills = sortedNames.map((name) => {
    const meta = libSkills.get(name);
    const agents = enabledMap[name] ? [...enabledMap[name]] : [];
    // Including the primary folder of an aliased one: a shared folder's entry is seen through it.
    const enabledDirs = dirsForAgentsIn(workspace, agents);
    const links = {};
    for (const target of TARGETS) {
      const info = inspectLink(workspace, library, target, name);
      links[target.dir] = serializeLinkInfo(info);
      if (enabledDirs.has(target.dir) && isStaleMirrorInfo(info)) {
        staleMirrorSet.add(name);
      }
    }
    // A second copy left by an older version is cleaned up by the same automatic resync.
    if (redundantCopies(workspace, library, name, agents).length > 0) staleMirrorSet.add(name);
    const globalLinks = {};
    const coverage = globalTargetsFor(metaRes.data, name);
    for (const gTarget of coverage.length ? coverage : GLOBAL_TARGETS) {
      const gInfo = inspectGlobalLink(home, library, gTarget, name);
      globalLinks[gTarget.key] = serializeLinkInfo(gInfo);
      if (coverage.length && isStaleMirrorInfo(gInfo)) {
        staleMirrorSet.add(name);
      }
    }
    // Expose recorded install source repo when present so the panel can tell same-source skills
    // apart from same-name skills from a different repository without inflating payload size.
    const rawSource = metaRes.data.skills[name]?.source;
    const source =
      rawSource && typeof rawSource.repo === 'string' && rawSource.repo
        ? { type: typeof rawSource.type === 'string' ? rawSource.type : 'github', repo: rawSource.repo }
        : undefined;
    return {
      name: meta.name,
      displayName: meta.displayName,
      description: meta.description,
      path: meta.path,
      tags: getSkillTagsFromMeta(metaRes.data, name),
      fileCount: countRegularFiles(meta.path),
      ...(source ? { source } : {}),
      enabled: agents.length > 0,
      agents,
      global: isSkillGlobal(metaRes.data, name),
      ...(isSkillGlobalOff(metaRes.data, name) ? { globalOff: true } : {}),
      globalTargets: coverage.map((t) => ({ id: t.id, agents: t.agents, explicit: metaRes.data.skills[name]?.globalTargets?.includes(t.id) === true })),
      links,
      globalLinks,
    };
  });

  // Also check other registered workspaces so the panel can auto-resync mirrors lagging elsewhere
  // (read-only registry scan, cheap stat/inode mirror checks).
  const reg = readWorkspaceRegistry(library, { pruneWrite: false });
  if (reg.ok) {
    for (const ws of reg.workspaces) {
      if (pathsEqual(ws, workspace)) continue;
      const otherRec = readRecord(ws);
      if (!otherRec.ok) continue;
      for (const [name, wsAgents] of Object.entries(otherRec.record.enabled)) {
        if (!libSkills.has(name) || staleMirrorSet.has(name)) continue;
        if (redundantCopies(ws, library, name, wsAgents).length > 0) staleMirrorSet.add(name);
        for (const dir of dirsForAgentsIn(ws, wsAgents)) {
          const target = getTargetByDir(dir);
          if (!target || effectiveTargetMode(ws, dir, target.mode) !== 'mirror') continue;
          const info = inspectLink(ws, library, target, name);
          if (isStaleMirrorInfo(info)) {
            staleMirrorSet.add(name);
            break;
          }
        }
      }
    }
  }

  const staleMirrors = Array.from(staleMirrorSet).sort(cmpAscii);

  const missingFromLibrary = Object.keys(enabledMap)
    .filter((name) => !libSkills.has(name))
    .sort(cmpAscii)
    .map((name) => {
      const links = {};
      for (const target of TARGETS) {
        links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, name));
      }
      return {
        name,
        enabled: true,
        agents: [...enabledMap[name]],
        links,
      };
    });

  return {
    exitCode: EXIT_CODES.OK,
    payload: {
      ok: true,
      command: 'list',
      cliVersion: CLI_VERSION,
      workspace,
      library,
      targets: TARGETS,
      agents: AGENTS,
      installedAgents: installedAgents(),
      globalCategories,
      // Lets the panel show its turn-off button only for a CLI that knows `global skill`.
      canGlobalOff: true,
      // Likewise for the one-click button: `--modified restore` (enable, global resolve).
      canRestore: true,
      record: {
        path: rec.path,
        exists: rec.exists,
        version: rec.record.version,
        enabled: rec.record.enabled,
      },
      skills,
      missingFromLibrary,
      staleMirrors,
      canDiscover: true,
      trashCount: countTrashEntries(library),
      errors: [],
    },
  };
}

export function chooseExitCode(errors) {
  if (errors.length === 0) return EXIT_CODES.OK;
  const codes = new Set(errors.map((e) => e.code));
  for (const c of codes) {
    if (
      c === 'RECORD_READ_ERROR' ||
      c === 'INVALID_RECORD' ||
      c === 'INVALID_META' ||
      c === 'INVALID_REGISTRY' ||
      c === 'REMOVE_BLOCKED' ||
      c === 'LOCK_TIMEOUT' ||
      c === 'IO_ERROR' ||
      c === 'FILE_IN_USE' ||
      c === 'GIT_EXCLUDE_ERROR' ||
      c === 'WORKSPACE_ACCESS_ERROR'
    ) {
      return EXIT_CODES.FAILURE;
    }
  }
  if (codes.has('SKILL_NOT_FOUND') || codes.has('SOURCE_NOT_FOUND') || codes.has('WORKSPACE_NOT_FOUND')) {
    return EXIT_CODES.NOT_FOUND;
  }
  if (
    codes.has('INVALID_NAME') ||
    codes.has('INVALID_TAG') ||
    codes.has('USAGE_ERROR') ||
    codes.has('UNKNOWN_FLAG') ||
    codes.has('CONFLICTING_FLAGS')
  ) {
    return EXIT_CODES.USAGE;
  }
  if (codes.has('LINK_CONFLICT') || codes.has('MIRROR_MODIFIED') || codes.has('SKILL_IS_GLOBAL')) {
    return EXIT_CODES.PARTIAL;
  }
  return EXIT_CODES.FAILURE;
}
