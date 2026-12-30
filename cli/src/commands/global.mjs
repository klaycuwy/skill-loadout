import { ALL_GLOBAL_TARGETS, EXIT_CODES, META_VERSION, globalTargetsFor } from '../constants.mjs';
import { cmpAscii, ioError, isValidSkillName, makeError } from '../fs-utils.mjs';
import {
  getGlobalCategoriesFromMeta,
  getMetaPath,
  getSkillTagsFromMeta,
  isSkillGlobalOff,
  readLibraryMeta,
  readLibrarySkills,
  validateSingleTag,
  writeLibraryMeta,
} from '../library.mjs';
import { inspectGlobalLink, physicalEntryPath } from '../links.mjs';
import { serializeLinkInfo, syncGlobalSkills } from '../global-sync.mjs';
import { mirrorModifiedError, restoreModifiedMirror, settleModifiedMirror } from '../modified.mjs';
import { chooseExitCode } from './list.mjs';

// ---------------------------------------------------------------------------
// Global command
// ---------------------------------------------------------------------------

export function cmdGlobal({ workspace, library, home, args, modified }) {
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

  // `orca-skill global resolve <name> --modified trash|keep`: decide about edited global copies of
  // one skill. `disable --modified` does the same for the copies inside a workspace.
  if (sub === 'resolve') {
    const name = args[1];
    const base = { command: 'global', action: 'resolve', name: name || null, workspace, library, home };
    if (args.length !== 2 || !isValidSkillName(name) || !modified) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          ...base,
          settled: [],
          errors: [makeError('USAGE_ERROR', 'Usage: global resolve <skill-name> --modified trash|keep|restore')],
        },
      };
    }
    const settled = [];
    const errors = [];
    // `restore` touches only the folders the skill is global in; nothing else is synced.
    if (modified === 'restore') {
      if (!readLibrarySkills(library).has(name)) {
        errors.push(makeError('SKILL_NOT_FOUND', `Skill "${name}" is not in the library`, { name }));
      }
      for (const gTarget of errors.length ? [] : globalTargetsFor(metaRes.data, name)) {
        const info = inspectGlobalLink(home, library, gTarget, name);
        if (!info.userModified) continue;
        try {
          settled.push(restoreModifiedMirror(library, name, info.path, { target: gTarget.key }));
        } catch (err) {
          if (err.settled) settled.push(err.settled);
          errors.push(ioError(`Failed to restore ${info.path}`, err, { name, path: info.path }));
        }
      }
      const exitCode = chooseExitCode(errors);
      return {
        exitCode,
        payload: { ok: exitCode === EXIT_CODES.OK, ...base, settled, linked: [], removed: [], errors },
      };
    }
    for (const gTarget of ALL_GLOBAL_TARGETS) {
      const info = inspectGlobalLink(home, library, gTarget, name);
      if (!info.userModified) continue;
      try {
        settled.push(settleModifiedMirror(library, name, info.path, modified, { target: gTarget.key }));
      } catch (err) {
        errors.push(ioError(`Failed to ${modified} the edited copy at ${info.path}`, err, { name, path: info.path }));
      }
    }
    // Put the library version back where a trashed copy was, if the skill is still global. Folders
    // just kept are the user's own now; reporting them as conflicts would contradict their choice.
    // By the physical entry: global folders that are one folder show the same entry under several paths.
    const kept = new Set(settled.filter((s) => s.action === 'kept').map((s) => physicalEntryPath(s.path)));
    const syncRes = syncGlobalSkills(library, home, metaRes.data, { onlyName: name });
    errors.push(...syncRes.errors.filter((e) => !(e.code === 'LINK_CONFLICT' && kept.has(physicalEntryPath(e.path)))));
    const exitCode = chooseExitCode(errors);
    return {
      exitCode,
      payload: { ok: exitCode === EXIT_CODES.OK, ...base, settled, linked: syncRes.linked, removed: syncRes.removed, errors },
    };
  }

  // `orca-skill global skill <name> off|on`: one skill of a global category, turned off everywhere
  // or back to what its categories and imported links say.
  if (sub === 'skill') {
    return cmdGlobalSkill({ workspace, library, home, args, modified, metaData: metaRes.data });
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
      errors: [makeError('USAGE_ERROR', `Unknown global subcommand "${sub}". Expected: global, global set <category> on|off, global skill <skill-name> off|on, global sync, or global resolve <skill-name> --modified trash|keep`)],
    },
  };
}

function cmdGlobalSkill({ workspace, library, home, args, modified, metaData }) {
  const [, name, mode] = args;
  const wasOff = isSkillGlobalOff(metaData, name);
  const result = (errors, extra = {}, exitCode = chooseExitCode(errors)) => ({
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'global',
      action: 'skill',
      name: name || null,
      // What meta.json says when the command ends.
      off: wasOff,
      workspace,
      library,
      home,
      settled: [],
      linked: [],
      removed: [],
      conflicts: [],
      workspacesCleaned: [],
      ...extra,
      errors,
    },
  });

  if (args.length !== 3 || !isValidSkillName(name) || (mode !== 'on' && mode !== 'off') || (mode === 'on' && modified)) {
    const usage = 'Usage: global skill <skill-name> off|on (off takes --modified trash|keep)';
    return result([makeError('USAGE_ERROR', usage)], {}, EXIT_CODES.USAGE);
  }
  if (!readLibrarySkills(library).has(name)) {
    const missing = makeError('SKILL_NOT_FOUND', `Skill "${name}" is not in the library`, { name });
    return result([missing], {}, EXIT_CODES.NOT_FOUND);
  }

  const off = mode === 'off';
  const settled = [];
  if (off) {
    // Edited copies first: nothing is changed until the user has decided about every one of them.
    // By the physical entry: global folders that are one folder hold one copy.
    const edited = new Map();
    for (const gTarget of ALL_GLOBAL_TARGETS) {
      const info = inspectGlobalLink(home, library, gTarget, name);
      if (info.userModified && !edited.has(physicalEntryPath(info.path))) {
        edited.set(physicalEntryPath(info.path), { gTarget, path: info.path });
      }
    }
    if (edited.size > 0 && !modified) {
      return result(Array.from(edited.values(), (e) => mirrorModifiedError(name, e.path)));
    }
    const errors = [];
    for (const { gTarget, path } of edited.values()) {
      try {
        settled.push(settleModifiedMirror(library, name, path, modified, { target: gTarget.key }));
      } catch (err) {
        errors.push(ioError(`Failed to ${modified} the edited copy at ${path}`, err, { name, path }));
      }
    }
    if (errors.length > 0) {
      syncGlobalSkills(library, home, metaData, { onlyName: name, ensureOnly: true });
      return result(errors, { settled });
    }
  }
  // Folders just kept are the user's own now; reporting them as conflicts would contradict them.
  const kept = new Set(settled.filter((s) => s.action === 'kept').map((s) => physicalEntryPath(s.path)));
  const notKept = (e) => !(e.code === 'LINK_CONFLICT' && kept.has(physicalEntryPath(e.path)));

  const entry = { ...metaData.skills[name] };
  if (off) entry.globalOff = true;
  else delete entry.globalOff;
  const skills = { ...metaData.skills, [name]: entry };
  if (Object.keys(entry).length === 0) delete skills[name];
  const nextData = { ...metaData, version: META_VERSION, skills };
  const metaError = (err) =>
    makeError('IO_ERROR', `Failed to write ${getMetaPath(library)}: ${err.message}`, { path: getMetaPath(library) });
  try {
    writeLibraryMeta(library, nextData);
  } catch (err) {
    // Trashed copies go back: the setting did not change.
    if (settled.length > 0) syncGlobalSkills(library, home, metaData, { onlyName: name, ensureOnly: true });
    return result([metaError(err)], { settled });
  }

  // Turning back on also cleans up this skill's now redundant copies in the workspaces.
  const sync = syncGlobalSkills(library, home, nextData, { onlyName: name, cleanWorkspaces: !off });
  const errors = sync.errors.filter(notKept);
  const done = {
    off,
    settled,
    linked: sync.linked,
    removed: sync.removed,
    conflicts: sync.conflicts.filter((c) => !kept.has(physicalEntryPath(c.path))),
    workspacesCleaned: sync.workspacesCleaned,
  };
  // A copy that could not be removed still reaches the agents: go back to global, so that what the
  // panel shows is what is on disk.
  if (off && errors.some((e) => e.code !== 'LINK_CONFLICT')) {
    try {
      writeLibraryMeta(library, metaData);
    } catch (err) {
      return result([...errors, metaError(err)], done);
    }
    const back = syncGlobalSkills(library, home, metaData, { onlyName: name, ensureOnly: true });
    errors.push(...back.errors.filter(notKept));
    return result(errors, { ...done, off: wasOff });
  }
  return result(errors, done);
}
