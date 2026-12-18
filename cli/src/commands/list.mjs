import {
  AGENTS,
  EXIT_CODES,
  GLOBAL_TARGETS,
  TARGETS,
  globalTargetsFor,
  installedAgents,
} from '../constants.mjs';
import { cmpAscii } from '../fs-utils.mjs';
import {
  countRegularFiles,
  countTrashEntries,
  getGlobalCategoriesFromMeta,
  getSkillTagsFromMeta,
  isSkillGlobal,
  readLibraryMeta,
  readLibrarySkills,
} from '../library.mjs';
import { readRecord } from '../record.mjs';
import { registerWorkspace } from '../registry.mjs';
import { inspectGlobalLink, inspectLink } from '../links.mjs';
import { serializeLinkInfo } from '../global-sync.mjs';

export function cmdList({ workspace, library, home }) {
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
    try {
      registerWorkspace(library, workspace);
    } catch {
      // best-effort registry update during list
    }
  }

  const enabledMap = rec.record.enabled;
  const globalCategories = getGlobalCategoriesFromMeta(metaRes.data);
  const libSkills = readLibrarySkills(library);
  const sortedNames = Array.from(libSkills.keys()).sort(cmpAscii);

  const skills = sortedNames.map((name) => {
    const meta = libSkills.get(name);
    const links = {};
    for (const target of TARGETS) {
      links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, name));
    }
    const globalLinks = {};
    const coverage = globalTargetsFor(metaRes.data, name);
    for (const gTarget of coverage.length ? coverage : GLOBAL_TARGETS) {
      globalLinks[gTarget.key] = serializeLinkInfo(inspectGlobalLink(home, library, gTarget, name));
    }
    const agents = enabledMap[name] ? [...enabledMap[name]] : [];
    return {
      name: meta.name,
      displayName: meta.displayName,
      description: meta.description,
      path: meta.path,
      tags: getSkillTagsFromMeta(metaRes.data, name),
      fileCount: countRegularFiles(meta.path),
      enabled: agents.length > 0,
      agents,
      global: isSkillGlobal(metaRes.data, name),
      globalTargets: coverage.map((t) => ({ id: t.id, agents: t.agents, explicit: metaRes.data.skills[name]?.globalTargets?.includes(t.id) === true })),
      links,
      globalLinks,
    };
  });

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
      workspace,
      library,
      targets: TARGETS,
      agents: AGENTS,
      installedAgents: installedAgents(),
      globalCategories,
      record: {
        path: rec.path,
        exists: rec.exists,
        version: rec.record.version,
        enabled: rec.record.enabled,
      },
      skills,
      missingFromLibrary,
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
  if (
    codes.has('INVALID_NAME') ||
    codes.has('INVALID_TAG') ||
    codes.has('USAGE_ERROR') ||
    codes.has('UNKNOWN_FLAG') ||
    codes.has('CONFLICTING_FLAGS')
  ) {
    return EXIT_CODES.USAGE;
  }
  if (codes.has('LINK_CONFLICT') || codes.has('SKILL_IS_GLOBAL')) {
    return EXIT_CODES.PARTIAL;
  }
  return EXIT_CODES.FAILURE;
}
