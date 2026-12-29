import fs from 'node:fs';
import path from 'node:path';
import { EXIT_CODES, META_VERSION, SKILL_NAME_RE, globalTargetsFor } from '../constants.mjs';
import {
  canonicalPath,
  cmpAscii,
  formatTimestamp,
  isValidSkillName,
  makeError,
  ioError,
  renameDirSync,
} from '../fs-utils.mjs';
import {
  isSkillGlobalOff,
  allocateTrashPath,
  getExpectedSkillDir,
  getLibrarySkillsDir,
  getMetaPath,
  getSkillTagsFromMeta,
  getTrashMetaDir,
  getTrashRoot,
  isValidTrashId,
  isValidTrashSkillDir,
  parseTrashIdFallback,
  readLibraryMeta,
  readTrashEntries,
  readTrashMeta,
  removeTrashMetaBestEffort,
  writeLibraryMeta,
  writeTrashMetaBestEffort,
} from '../library.mjs';
import { deleteTrashEntry } from '../mirror.mjs';
import { dropUnrelatedConflicts, syncGlobalSkills } from '../global-sync.mjs';
import { hasSkillFile } from '../modified.mjs';
import { resyncReplacedSkill } from './install.mjs';
import { chooseExitCode } from './list.mjs';

// ---------------------------------------------------------------------------
// Trash command (list / restore / delete / empty)
// ---------------------------------------------------------------------------

/** A skill's meta entry with the turn-off setting as given. */
function withGlobalOff(entry, off) {
  const { globalOff, ...rest } = entry;
  return off ? { ...rest, globalOff: true } : rest;
}

export function cmdTrash({ workspace, library, home, args, replace }) {
  const action = args.length > 0 ? args[0] : 'list';
  const validActions = new Set(['list', 'restore', 'delete', 'empty']);
  if (!validActions.has(action)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        errors: [
          makeError(
            'USAGE_ERROR',
            `Unknown trash subcommand "${action}". Expected one of: list, restore, delete, empty`
          ),
        ],
      },
    };
  }

  if (action !== 'restore' && replace) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        errors: [makeError('USAGE_ERROR', '--replace is only valid with trash restore')],
      },
    };
  }

  if (action === 'list') {
    if (args.length > 1) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'trash',
          action: 'list',
          workspace,
          library,
          items: [],
          errors: [makeError('USAGE_ERROR', 'trash list does not accept extra arguments')],
        },
      };
    }
    const items = readTrashEntries(library);
    return {
      exitCode: EXIT_CODES.OK,
      payload: {
        ok: true,
        command: 'trash',
        action: 'list',
        workspace,
        library,
        items,
        errors: [],
      },
    };
  }

  if (action === 'empty') {
    if (args.length > 1) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'trash',
          action: 'empty',
          workspace,
          library,
          deletedCount: 0,
          deletedIds: [],
          errors: [makeError('USAGE_ERROR', 'trash empty does not accept extra arguments')],
        },
      };
    }
    const trashRoot = getTrashRoot(library);
    const deletedIds = [];
    const errors = [];
    let entries = [];
    try {
      entries = fs.readdirSync(trashRoot, { withFileTypes: true });
    } catch (err) {
      if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) {
        errors.push(makeError('IO_ERROR', `Failed to read trash directory: ${err.message}`, { path: trashRoot }));
      }
    }

    for (const entry of entries) {
      const id = entry.name;
      if (!isValidTrashId(id)) continue;
      const entryDir = path.join(trashRoot, id);
      if (!isValidTrashSkillDir(library, id)) continue;
      try {
        deleteTrashEntry(entryDir);
        removeTrashMetaBestEffort(library, id);
        deletedIds.push(id);
      } catch (err) {
        errors.push(ioError(`Failed to permanently delete "${id}"`, err, { name: id, path: entryDir }));
      }
    }

    // Clean up orphaned metadata sidecars if any remain
    const metaDir = getTrashMetaDir(library);
    try {
      if (fs.existsSync(metaDir)) {
        for (const f of fs.readdirSync(metaDir)) {
          if (!f.endsWith('.json')) continue;
          const id = f.slice(0, -5);
          if (!fs.existsSync(path.join(trashRoot, id))) {
            removeTrashMetaBestEffort(library, id);
          }
        }
      }
    } catch {
      // ignore metadata cleanup errors
    }

    deletedIds.sort(cmpAscii);
    const exitCode = errors.length === 0 ? EXIT_CODES.OK : deletedIds.length > 0 ? EXIT_CODES.PARTIAL : EXIT_CODES.FAILURE;
    return {
      exitCode,
      payload: {
        ok: errors.length === 0,
        command: 'trash',
        action: 'empty',
        workspace,
        library,
        deletedCount: deletedIds.length,
        deletedIds,
        errors,
      },
    };
  }

  // restore or delete requires an exact trash entry id
  if (args.length !== 2) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        id: args[1] || null,
        errors: [makeError('USAGE_ERROR', `trash ${action} requires exactly one trash entry id`)],
      },
    };
  }

  const id = args[1];
  if (!isValidTrashId(id)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        id,
        errors: [
          makeError(
            'INVALID_NAME',
            `Invalid trash id "${id}": must match ${SKILL_NAME_RE} without path separators or ".."`,
            { name: id }
          ),
        ],
      },
    };
  }

  const trashRoot = getTrashRoot(library);
  const entryDir = path.join(trashRoot, id);
  if (!isValidTrashSkillDir(library, id)) {
    return {
      exitCode: EXIT_CODES.NOT_FOUND,
      payload: {
        ok: false,
        command: 'trash',
        action,
        workspace,
        library,
        id,
        errors: [
          makeError('TRASH_NOT_FOUND', `Trash entry "${id}" was not found`, { name: id, path: entryDir }),
        ],
      },
    };
  }

  const sidecar = readTrashMeta(library, id);
  const fallback = parseTrashIdFallback(id);
  const targetName = sidecar && isValidSkillName(sidecar.name) ? sidecar.name : fallback.name;

  if (action === 'delete') {
    try {
      deleteTrashEntry(entryDir);
      removeTrashMetaBestEffort(library, id);
    } catch (err) {
      return {
        exitCode: EXIT_CODES.FAILURE,
        payload: {
          ok: false,
          command: 'trash',
          action: 'delete',
          workspace,
          library,
          id,
          name: isValidSkillName(targetName) ? targetName : null,
          errors: [ioError(`Failed to permanently delete "${id}"`, err, { name: id, path: entryDir })],
        },
      };
    }
    return {
      exitCode: EXIT_CODES.OK,
      payload: {
        ok: true,
        command: 'trash',
        action: 'delete',
        workspace,
        library,
        id,
        name: isValidSkillName(targetName) ? targetName : null,
        errors: [],
      },
    };
  }

  // action === 'restore'
  if (!hasSkillFile(entryDir)) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: isValidSkillName(targetName) ? targetName : null,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [
          makeError(
            'TRASH_NO_SKILL_MD',
            `"${id}" has no SKILL.md, so it cannot become a library skill; its files are in ${entryDir}`,
            { name: id, path: entryDir }
          ),
        ],
      },
    };
  }

  if (!isValidSkillName(targetName)) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: null,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [makeError('INVALID_NAME', `Cannot restore trash entry "${id}": invalid target skill name "${targetName}"`, { name: id })],
      },
    };
  }

  // (v1.0.0 review A#8) Validate meta.json before moving anything: restore used to move the
  // entry and delete its sidecar first, then fail and lose the saved tags.
  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: targetName,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [metaRes.error],
      },
    };
  }

  const skillsDir = getLibrarySkillsDir(library);
  const destDir = getExpectedSkillDir(library, targetName);
  const destExists = fs.existsSync(destDir);
  if (destExists && !replace) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: targetName,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [
          makeError(
            'SKILL_EXISTS',
            `Skill "${targetName}" already exists in library (pass --replace to overwrite)`,
            { name: targetName, path: destDir }
          ),
        ],
      },
    };
  }

  let trashedPath = null;
  let replacedTrashId = null;
  try {
    fs.mkdirSync(skillsDir, { recursive: true });
    if (destExists) {
      const ts = formatTimestamp();
      const alloc = allocateTrashPath(library, targetName, ts, entryDir);
      const prevMeta =
        metaRes.data.skills && Object.prototype.hasOwnProperty.call(metaRes.data.skills, targetName)
          ? metaRes.data.skills[targetName]
          : null;
      renameDirSync(destDir, alloc.path);
      trashedPath = canonicalPath(alloc.path);
      replacedTrashId = alloc.id;
      writeTrashMetaBestEffort(library, replacedTrashId, {
        name: targetName,
        trashedAt: new Date().toISOString(),
        reason: 'replace',
        meta: prevMeta,
      });
    }

    try {
      renameDirSync(entryDir, destDir);
    } catch (renameErr) {
      if (trashedPath && !fs.existsSync(destDir)) {
        try {
          renameDirSync(trashedPath, destDir);
          if (replacedTrashId) removeTrashMetaBestEffort(library, replacedTrashId);
        } catch {
          // ignore rollback error
        }
      }
      throw renameErr;
    }
  } catch (err) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'trash',
        action: 'restore',
        workspace,
        library,
        id,
        name: targetName,
        replaced: false,
        trashedPath: null,
        tags: [],
        errors: [ioError(`Failed to restore "${targetName}"`, err, { name: targetName, path: destDir })],
      },
    };
  }

  removeTrashMetaBestEffort(library, id);

  // Restore saved skill metadata (tags, source, etc.) if present in sidecar
  const errors = [];
  let restoredTags = [];
  const savedMeta =
    sidecar && sidecar.meta && typeof sidecar.meta === 'object' && !Array.isArray(sidecar.meta)
      ? sidecar.meta
      : null;

  // metaRes was validated before the move (v1.0.0 review A#8)
  let latestMetaData = metaRes.data;
  if (savedMeta) {
    const nextData = {
      ...metaRes.data,
      version: META_VERSION,
      skills: {
        ...metaRes.data.skills,
        // Replacing a skill keeps what is chosen for it now; restoring a deleted one, what it had.
        [targetName]: destExists ? withGlobalOff(savedMeta, isSkillGlobalOff(metaRes.data, targetName)) : savedMeta,
      },
    };
    try {
      writeLibraryMeta(library, nextData);
      latestMetaData = nextData;
      restoredTags = getSkillTagsFromMeta(nextData, targetName);
    } catch (err) {
      errors.push(
        makeError('IO_ERROR', `Restored "${targetName}" but failed updating meta.json: ${err.message}`, {
          name: targetName,
          path: getMetaPath(library),
        })
      );
    }
  } else if (destExists) {
    // Legacy trash item without sidecar replaced an existing skill: do not silently carry over
    // the replaced skill's tags/source onto the restored legacy copy (the replaced copy's meta is preserved in its own trash sidecar).
    if (metaRes.data.skills && Object.prototype.hasOwnProperty.call(metaRes.data.skills, targetName)) {
      const nextData = {
        ...metaRes.data,
        version: META_VERSION,
        skills: { ...metaRes.data.skills },
      };
      delete nextData.skills[targetName];
      if (isSkillGlobalOff(metaRes.data, targetName)) nextData.skills[targetName] = { globalOff: true };
      try {
        writeLibraryMeta(library, nextData);
        latestMetaData = nextData;
      } catch (err) {
        errors.push(
          makeError('IO_ERROR', `Restored "${targetName}" but failed clearing replaced metadata: ${err.message}`, {
            name: targetName,
            path: getMetaPath(library),
          })
        );
      }
    }
    restoredTags = [];
  } else {
    restoredTags = getSkillTagsFromMeta(metaRes.data, targetName);
  }

  if (destExists) {
    errors.push(...resyncReplacedSkill(library, home, targetName));
    // A restored version can drop the last explicit target of the replaced
    // version. There is no desired global skill for resync to visit then.
    if (!globalTargetsFor(latestMetaData, targetName).length && globalTargetsFor(metaRes.data, targetName).length) {
      errors.push(...syncGlobalSkills(library, home, latestMetaData, { onlyName: targetName }).errors);
    }
  } else if (globalTargetsFor(latestMetaData, targetName).length) {
    const syncRes = syncGlobalSkills(library, home, latestMetaData);
    // The skill is already restored: ignore conflicts of other, unrelated global skills.
    errors.push(...dropUnrelatedConflicts(syncRes.errors, targetName));
  }

  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'trash',
      action: 'restore',
      workspace,
      library,
      id,
      name: targetName,
      replaced: destExists,
      trashedPath,
      tags: restoredTags,
      errors,
    },
  };
}
