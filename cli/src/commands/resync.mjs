import { EXIT_CODES } from '../constants.mjs';
import { cmpAscii, isValidSkillName, makeError } from '../fs-utils.mjs';
import { readLibrarySkills } from '../library.mjs';
import { chooseExitCode } from './list.mjs';
import { resyncReplacedSkill } from './install.mjs';

// ---------------------------------------------------------------------------
// Resync command (rebuild mirror copies after external library sync)
// ---------------------------------------------------------------------------

export function cmdResync({ workspace, library, home, names }) {
  const libSkills = readLibrarySkills(library);
  const targets = names && names.length > 0 ? [...new Set(names)] : Array.from(libSkills.keys()).sort(cmpAscii);
  const invalid = targets.filter((n) => !isValidSkillName(n));
  if (invalid.length > 0) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'resync',
        workspace,
        library,
        synced: [],
        errors: invalid.map((n) => makeError('INVALID_NAME', `Invalid skill name "${n}"`, { name: n })),
      },
    };
  }

  const synced = [];
  const errors = [];
  for (const name of targets) {
    if (!libSkills.has(name)) {
      errors.push(makeError('SKILL_NOT_FOUND', `Skill "${name}" not found in library`, { name }));
      continue;
    }
    const errs = resyncReplacedSkill(library, home, name);
    errors.push(...errs);
    synced.push(name);
  }

  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'resync',
      workspace,
      library,
      synced,
      errors,
    },
  };
}
