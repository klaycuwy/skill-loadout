import { EXIT_CODES, META_VERSION, globalTargetsFor } from '../constants.mjs';
import { cmpAscii, makeError } from '../fs-utils.mjs';
import {
  getGlobalCategoriesFromMeta,
  getMetaPath,
  getSkillTagsFromMeta,
  readLibraryMeta,
  readLibrarySkills,
  validateSingleTag,
  writeLibraryMeta,
} from '../library.mjs';
import { inspectGlobalLink } from '../links.mjs';
import { serializeLinkInfo, syncGlobalSkills } from '../global-sync.mjs';
import { chooseExitCode } from './list.mjs';

// ---------------------------------------------------------------------------
// Global command
// ---------------------------------------------------------------------------

export function cmdGlobal({ workspace, library, home, args }) {
  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'global',
        action: args[0] || 'status',
        workspace,
        library,
        home,
        globalCategories: [],
        errors: [metaRes.error],
      },
    };
  }

  // `orca-skill global [--json | --frame <nonce>]`
  if (args.length === 0) {
    const globalCategories = getGlobalCategoriesFromMeta(metaRes.data);
    const libSkills = readLibrarySkills(library);
    const desiredNames = Array.from(libSkills.keys())
      .filter((name) => globalTargetsFor(metaRes.data, name).length > 0)
      .sort(cmpAscii);

    const conflicts = [];
    const skills = desiredNames.map((name) => {
      const links = {};
      for (const gTarget of globalTargetsFor(metaRes.data, name)) {
        const info = inspectGlobalLink(home, library, gTarget, name);
        links[gTarget.key] = serializeLinkInfo(info);
        if (info.status === 'conflict') {
          conflicts.push({
            name,
            dir: gTarget.key,
            path: info.path,
            detail: info.detail || 'conflict',
          });
        }
      }
      return {
        name,
        tags: getSkillTagsFromMeta(metaRes.data, name),
        links,
      };
    });

    return {
      exitCode: EXIT_CODES.OK,
      payload: {
        ok: true,
        command: 'global',
        action: 'status',
        workspace,
        library,
        home,
        globalCategories,
        skills,
        conflicts,
        errors: [],
      },
    };
  }

  const sub = args[0];

  // `orca-skill global sync`
  if (sub === 'sync') {
    if (args.length !== 1) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'global',
          action: 'sync',
          workspace,
          library,
          home,
          globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [makeError('USAGE_ERROR', 'global sync does not accept extra arguments')],
        },
      };
    }

    const syncRes = syncGlobalSkills(library, home, metaRes.data);
    const exitCode = chooseExitCode(syncRes.errors);
    return {
      exitCode,
      payload: {
        ok: exitCode === EXIT_CODES.OK,
        command: 'global',
        action: 'sync',
        workspace,
        library,
        home,
        globalCategories: syncRes.globalCategories,
        linked: syncRes.linked,
        removed: syncRes.removed,
        conflicts: syncRes.conflicts,
        workspacesCleaned: syncRes.workspacesCleaned,
        errors: syncRes.errors,
      },
    };
  }

  // `orca-skill global set <category> on|off`
  if (sub === 'set') {
    if (args.length !== 3) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'global',
          action: 'set',
          workspace,
          library,
          home,
          globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [makeError('USAGE_ERROR', 'Usage: global set <category> on|off')],
        },
      };
    }

    const rawCategory = args[1];
    const mode = args[2];
    if (mode !== 'on' && mode !== 'off') {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'global',
          action: 'set',
          workspace,
          library,
          home,
          globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [makeError('USAGE_ERROR', `Invalid mode "${mode}": expected "on" or "off"`)],
        },
      };
    }

    const catCheck = validateSingleTag(rawCategory);
    if (!catCheck.ok) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'global',
          action: 'set',
          workspace,
          library,
          home,
          globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [catCheck.error],
        },
      };
    }

    const category = catCheck.tag;
    const currentCats = getGlobalCategoriesFromMeta(metaRes.data);
    let nextCats;
    if (mode === 'on') {
      nextCats = currentCats.includes(category) ? [...currentCats] : [...currentCats, category];
    } else {
      nextCats = currentCats.filter((c) => c !== category);
    }

    const nextData = {
      ...metaRes.data,
      version: META_VERSION,
      globalCategories: nextCats,
      skills: { ...metaRes.data.skills },
    };

    try {
      writeLibraryMeta(library, nextData);
    } catch (err) {
      return {
        exitCode: EXIT_CODES.FAILURE,
        payload: {
          ok: false,
          command: 'global',
          action: 'set',
          category,
          enabled: mode === 'on',
          workspace,
          library,
          home,
          globalCategories: currentCats,
          linked: [],
          removed: [],
          conflicts: [],
          workspacesCleaned: [],
          errors: [makeError('IO_ERROR', `Failed to write ${getMetaPath(library)}: ${err.message}`, { path: getMetaPath(library) })],
        },
      };
    }

    const syncRes = syncGlobalSkills(library, home, nextData);
    const exitCode = chooseExitCode(syncRes.errors);
    return {
      exitCode,
      payload: {
        ok: exitCode === EXIT_CODES.OK,
        command: 'global',
        action: 'set',
        category,
        enabled: mode === 'on',
        workspace,
        library,
        home,
        globalCategories: syncRes.globalCategories,
        linked: syncRes.linked,
        removed: syncRes.removed,
        conflicts: syncRes.conflicts,
        workspacesCleaned: syncRes.workspacesCleaned,
        errors: syncRes.errors,
      },
    };
  }

  return {
    exitCode: EXIT_CODES.USAGE,
    payload: {
      ok: false,
      command: 'global',
      action: sub,
      workspace,
      library,
      home,
      globalCategories: getGlobalCategoriesFromMeta(metaRes.data),
      errors: [makeError('USAGE_ERROR', `Unknown global subcommand "${sub}". Expected: global, global set <category> on|off, or global sync`)],
    },
  };
}
