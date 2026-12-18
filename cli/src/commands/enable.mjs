import fs from 'node:fs';
import path from 'node:path';
import { EXIT_CODES, SKILL_FILENAME, SKILL_NAME_RE, TARGETS } from '../constants.mjs';
import {
  canonicalPath,
  dirsForAgents,
  isValidSkillName,
  makeError,
  parseAgentsFlag,
} from '../fs-utils.mjs';
import {
  getExpectedSkillDir,
  hasValidSkillInLibrary,
  isSkillGlobal,
  readLibraryMeta,
} from '../library.mjs';
import { cloneEnabledMap, normalizeEnabledMap, readRecord, writeRecord } from '../record.mjs';
import { registerWorkspace } from '../registry.mjs';
import { buildAndInstallMirror } from '../mirror.mjs';
import { findTargetDirAlias, inspectLink, removeManagedEntry } from '../links.mjs';
import { serializeLinkInfo } from '../global-sync.mjs';
import { updateGitExclude } from '../git-exclude.mjs';
import { chooseExitCode } from './list.mjs';

export function cmdEnable({ workspace, library, names, agents: requestedAgentsInput }) {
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

  let requestedAgents;
  if (requestedAgentsInput !== undefined) {
    const parsedAgents = parseAgentsFlag(requestedAgentsInput);
    if (!parsedAgents.ok) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'enable',
          workspace,
          library,
          targets: TARGETS,
          results: [],
          errors: [parsedAgents.error],
        },
      };
    }
    requestedAgents = parsedAgents.agents;
  } else {
    requestedAgents = [...ALL_AGENT_IDS];
  }

  const desiredDirs = new Set(dirsForAgents(requestedAgents));
  // If a requested folder is an alias of another target folder, the entry has to be created in
  // the primary folder (the alias then shows it too); see findTargetDirAlias.
  for (const dir of [...desiredDirs]) {
    const primaryDir = findTargetDirAlias(workspace, dir);
    if (primaryDir !== null) desiredDirs.add(primaryDir);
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

  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'enable',
        workspace,
        library,
        targets: TARGETS,
        results: [],
        errors: [metaRes.error],
      },
    };
  }

  const enabledMap = cloneEnabledMap(rec.record.enabled);
  const errors = [];
  const results = [];
  const seen = new Set();
  let mutatedRecord = false;

  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);

    const prevAgents = enabledMap[name] ? [...enabledMap[name]] : [];

    if (!isValidSkillName(name)) {
      const err = makeError(
        'INVALID_NAME',
        `Invalid skill name "${name}": must match ${SKILL_NAME_RE} without path separators or "..", and must not be a reserved name (Object.prototype keys such as toString, Windows device names such as CON, or a trailing ".")`,
        { name }
      );
      errors.push(err);
      results.push({ name, ok: false, enabled: prevAgents.length > 0, agents: prevAgents, links: {} });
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
      results.push({ name, ok: false, enabled: prevAgents.length > 0, agents: prevAgents, links: {} });
      continue;
    }

    if (isSkillGlobal(metaRes.data, name)) {
      const err = makeError(
        'SKILL_IS_GLOBAL',
        `Skill "${name}" belongs to a global category and is managed globally; cannot enable per-workspace`,
        { name }
      );
      errors.push(err);
      results.push({ name, ok: false, enabled: prevAgents.length > 0, agents: prevAgents, links: {} });
      continue;
    }

    const expectedTarget = canonicalPath(getExpectedSkillDir(library, name));
    const links = {};
    let skillHadError = false;

    // Pre-inspect existing targets before mutating any mirror so rebuilding/removing one target
    // cannot drop a shared hard-link's nlink to 1 before another target in this workspace is judged.
    // Targets that were initially missing are re-inspected in-loop in case an alias folder becomes live.
    const preInspected = new Map(TARGETS.map((t) => [t.dir, inspectLink(workspace, library, t, name)]));

    for (const target of TARGETS) {
      const targetDirAbs = path.join(workspace, target.dir);
      const cachedInfo = preInspected.get(target.dir);
      const info = cachedInfo && cachedInfo.status !== 'missing' ? cachedInfo : inspectLink(workspace, library, target, name);

      // Aliased folder: everything happens in its primary folder (findTargetDirAlias).
      if (info.alias) {
        links[target.dir] = serializeLinkInfo(info, 'shared');
        continue;
      }

      if (desiredDirs.has(target.dir)) {
        if (info.status === 'linked') {
          links[target.dir] = serializeLinkInfo(info, 'unchanged');
          continue;
        }

        if (info.status === 'missing') {
          try {
            if (target.mode === 'mirror') {
              const created = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
              links[target.dir] = serializeLinkInfo(created, 'created');
            } else {
              fs.mkdirSync(targetDirAbs, { recursive: true });
              fs.symlinkSync(expectedTarget, info.path, 'dir');
              links[target.dir] = serializeLinkInfo(
                { status: 'linked', owned: true, mode: 'symlink', path: info.path, target: expectedTarget },
                'created'
              );
            }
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
              { status: 'conflict', owned: false, mode: target.mode, path: info.path, detail: err.message },
              'conflict'
            );
          }
          continue;
        }

        // Mirror re-sync / legacy symlink migration when owned & broken (never if userModified/conflict)
        if (target.mode === 'mirror' && info.status === 'broken' && info.owned && !info.userModified) {
          try {
            const synced = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
            links[target.dir] = serializeLinkInfo(synced, 'created');
          } catch (err) {
            skillHadError = true;
            errors.push(
              makeError('IO_ERROR', `Failed to sync mirror for ${name} at ${info.path}: ${err.message}`, {
                name,
                path: info.path,
              })
            );
            links[target.dir] = serializeLinkInfo(info, 'error');
          }
          continue;
        }

        // Conflict (real file/dir, user-modified mirror, or foreign symlink): NEVER touch
        skillHadError = true;
        errors.push(
          makeError(
            'LINK_CONFLICT',
            `Conflict at ${info.path} (${info.detail || info.status}); left untouched`,
            { name, path: info.path }
          )
        );
        links[target.dir] = serializeLinkInfo(info, 'conflict');
      } else {
        // Target dir is NOT desired for this agent set: remove OUR own link/mirror if present
        if (info.status === 'missing') {
          links[target.dir] = serializeLinkInfo(info, 'absent');
          continue;
        }

        if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
          try {
            removeManagedEntry(info.path, {
              isMirror: target.mode === 'mirror',
              legacySymlink: Boolean(info.legacySymlink),
            });
            links[target.dir] = serializeLinkInfo(
              { status: 'missing', owned: false, mode: target.mode, path: info.path },
              'removed'
            );
          } catch (err) {
            skillHadError = true;
            errors.push(
              makeError('IO_ERROR', `Failed to remove managed entry ${info.path}: ${err.message}`, {
                name,
                path: info.path,
              })
            );
            links[target.dir] = serializeLinkInfo(info, 'error');
          }
          continue;
        }

        if (info.userModified) {
          skillHadError = true;
          errors.push(
            makeError(
              'LINK_CONFLICT',
              `Left user-modified mirror untouched at ${info.path} (${info.detail || info.status})`,
              { name, path: info.path }
            )
          );
          links[target.dir] = serializeLinkInfo(info, 'skipped_conflict');
          continue;
        }

        // Unmanaged foreign entry in a non-desired target dir: leave untouched without error
        links[target.dir] = serializeLinkInfo(info, 'unchanged');
      }
    }

    enabledMap[name] = [...requestedAgents];
    mutatedRecord = true;
    results.push({ name, ok: !skillHadError, enabled: true, agents: [...requestedAgents], links });
  }

  let savedRecord = {
    path: rec.path,
    exists: rec.exists,
    version: rec.record.version,
    enabled: normalizeEnabledMap(enabledMap),
  };
  let gitExclude = { updated: false, path: null, entries: [] };

  if (mutatedRecord) {
    try {
      savedRecord = writeRecord(workspace, enabledMap);
    } catch (err) {
      errors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
    }
    try {
      registerWorkspace(library, workspace);
    } catch {
      // best-effort registry update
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

export function cmdDisable({ workspace, library, names }) {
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

  const enabledMap = cloneEnabledMap(rec.record.enabled);
  const initialCount = Object.keys(enabledMap).length;
  const errors = [];
  const results = [];
  const seen = new Set();
  let processedAnyValid = false;

  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);

    const prevAgents = enabledMap[name] ? [...enabledMap[name]] : [];

    if (!isValidSkillName(name)) {
      errors.push(
        makeError(
          'INVALID_NAME',
          `Invalid skill name "${name}": must match ${SKILL_NAME_RE} without path separators or "..", and must not be a reserved name (Object.prototype keys such as toString, Windows device names such as CON, or a trailing ".")`,
          { name }
        )
      );
      results.push({ name, ok: false, wasEnabled: prevAgents.length > 0, enabled: prevAgents.length > 0, agents: prevAgents, links: {} });
      continue;
    }

    processedAnyValid = true;
    const wasEnabled = prevAgents.length > 0;
    const links = {};
    let skillHadError = false;

    // Pre-inspect all target folders before removing any mirror so removing one target cannot drop
    // a shared hard-link's nlink to 1 before another target in this workspace is judged.
    const preInspected = new Map(TARGETS.map((t) => [t.dir, inspectLink(workspace, library, t, name)]));

    for (const target of TARGETS) {
      const info = preInspected.get(target.dir);

      // Aliased folder: its entry is removed through the primary folder (findTargetDirAlias).
      if (info.alias) {
        links[target.dir] = serializeLinkInfo(info, 'shared');
        continue;
      }

      if (info.status === 'missing') {
        links[target.dir] = serializeLinkInfo(info, 'absent');
        continue;
      }

      // ONLY remove if it is OUR managed symlink or OUR unmodified mirror directory
      if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
        try {
          removeManagedEntry(info.path, {
            isMirror: target.mode === 'mirror',
            legacySymlink: Boolean(info.legacySymlink),
          });
          links[target.dir] = serializeLinkInfo(
            { status: 'missing', owned: false, mode: target.mode, path: info.path },
            'removed'
          );
        } catch (err) {
          skillHadError = true;
          errors.push(
            makeError('IO_ERROR', `Failed to remove managed entry ${info.path}: ${err.message}`, {
              name,
              path: info.path,
            })
          );
          links[target.dir] = serializeLinkInfo(info, 'error');
        }
        continue;
      }

      // Real file/dir, user-modified mirror, or foreign symlink: NEVER touch, report it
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

    delete enabledMap[name];
    results.push({ name, ok: !skillHadError, wasEnabled, enabled: false, agents: [], links });
  }

  let savedRecord = {
    path: rec.path,
    exists: rec.exists,
    version: rec.record.version,
    enabled: normalizeEnabledMap(enabledMap),
  };
  let gitExclude = { updated: false, path: null, entries: [] };

  if (processedAnyValid) {
    if (rec.exists || initialCount !== Object.keys(enabledMap).length) {
      try {
        savedRecord = writeRecord(workspace, enabledMap);
      } catch (err) {
        errors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
      }
      try {
        registerWorkspace(library, workspace);
      } catch {
        // best-effort registry update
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
