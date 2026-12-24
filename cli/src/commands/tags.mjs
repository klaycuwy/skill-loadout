import path from 'node:path';
import { EXIT_CODES, META_VERSION, SKILL_FILENAME, SKILL_NAME_RE } from '../constants.mjs';
import { isValidSkillName, makeError } from '../fs-utils.mjs';
import {
  getExpectedSkillDir,
  getMetaPath,
  hasValidSkillInLibrary,
  readLibraryMeta,
  validateAndNormalizeTags,
  writeLibraryMeta,
} from '../library.mjs';
import { dropUnrelatedConflicts, syncGlobalSkills } from '../global-sync.mjs';
import { chooseExitCode } from './list.mjs';

// ---------------------------------------------------------------------------
// Tags command
// ---------------------------------------------------------------------------

export function cmdTags({ workspace, library, home, args }) {
  if (args.length === 0) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name: null,
        tags: [],
        errors: [makeError('USAGE_ERROR', 'tags requires a skill name')],
      },
    };
  }

  const name = args[0];
  const rawTags = args.slice(1);

  if (!isValidSkillName(name)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [
          makeError(
            'INVALID_NAME',
            `Invalid skill name "${name}": must match ${SKILL_NAME_RE} without path separators or "..", and must not be a reserved name (Object.prototype keys such as toString, Windows device names such as CON, or a trailing ".")`,
            { name }
          ),
        ],
      },
    };
  }

  if (!hasValidSkillInLibrary(library, name)) {
    const expectedDir = getExpectedSkillDir(library, name);
    return {
      exitCode: EXIT_CODES.NOT_FOUND,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [
          makeError(
            'SKILL_NOT_FOUND',
            `Skill "${name}" not found in library (expected ${path.join(expectedDir, SKILL_FILENAME)})`,
            { name, path: expectedDir }
          ),
        ],
      },
    };
  }

  const tagRes = validateAndNormalizeTags(rawTags);
  if (!tagRes.ok) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [makeError(tagRes.error.code, tagRes.error.message, { name })],
      },
    };
  }

  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [metaRes.error],
      },
    };
  }

  const nextData = { ...metaRes.data, version: META_VERSION, skills: { ...metaRes.data.skills } };
  const existingSkillMeta =
    nextData.skills[name] && typeof nextData.skills[name] === 'object' && !Array.isArray(nextData.skills[name])
      ? { ...nextData.skills[name] }
      : {};

  if (tagRes.tags.length === 0) {
    delete existingSkillMeta.tags;
    if (Object.keys(existingSkillMeta).length === 0) {
      delete nextData.skills[name];
    } else {
      nextData.skills[name] = { ...existingSkillMeta, tags: [] };
    }
  } else {
    nextData.skills[name] = { ...existingSkillMeta, tags: tagRes.tags };
  }

  try {
    writeLibraryMeta(library, nextData);
  } catch (err) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'tags',
        workspace,
        library,
        name,
        tags: [],
        errors: [makeError('IO_ERROR', `Failed to write ${getMetaPath(library)}: ${err.message}`, { name, path: getMetaPath(library) })],
      },
    };
  }

  const syncRes = syncGlobalSkills(library, home, nextData);
  // The tags are already written: only conflicts about this skill (e.g. it just became global and
  // something else sits at its global path) belong to this command.
  const errors = dropUnrelatedConflicts(syncRes.errors, name);
  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'tags',
      workspace,
      library,
      name,
      tags: tagRes.tags,
      globalSync: {
        globalCategories: syncRes.globalCategories,
        linked: syncRes.linked,
        removed: syncRes.removed,
        conflicts: syncRes.conflicts,
        workspacesCleaned: syncRes.workspacesCleaned,
      },
      errors,
    },
  };
}
