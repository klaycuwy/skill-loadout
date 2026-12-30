import fs from 'node:fs';
import path from 'node:path';
import { ALL_AGENT_IDS, EXIT_CODES, SKILL_FILENAME, SKILL_NAME_RE, TARGETS } from '../constants.mjs';
import {
  canonicalPath,
  isValidSkillName,
  ioError,
  makeError,
  normalizeAgents,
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
import { mirrorModifiedError, restoreModifiedMirror, settleModifiedMirror } from '../modified.mjs';
import {
  agentHasSkill,
  agentsStillLinked,
  dirsForAgentsIn,
  inspectLink,
  redundantDirsFor,
  removeManagedEntry,
} from '../links.mjs';
import { serializeLinkInfo } from '../global-sync.mjs';
import { updateGitExclude } from '../git-exclude.mjs';
import { chooseExitCode } from './list.mjs';

export function cmdEnable({ workspace, library, names, agents: requestedAgentsInput, modified }) {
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

  // If a requested folder is an alias of another target folder, the entry has to be created in the
  // primary folder (the alias then shows it too); see findTargetDirAlias.
  const desiredDirsFor = (agents) => dirsForAgentsIn(workspace, agents);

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

  if (modified === 'restore') return restoreEdited({ workspace, library, names, rec });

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
  // What puts the disk back, per skill, should the record not be writable.
  const undo = new Map();

  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);

    const prevAgents = enabledMap[name] ? [...enabledMap[name]] : [];
    // The folders the record had in use before this command (the primary folder of an alias too).
    const prevDirs = dirsForAgentsIn(workspace, prevAgents);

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
    const undoSteps = [];
    undo.set(name, { agents: prevAgents, steps: undoSteps });
    let skillHadError = false;
    let removalFailed = false;
    // Folders where writing this skill failed: what is not on disk there is not recorded as on.
    const writeFailed = new Set();

    // Pre-inspect existing targets before mutating any of them. Targets that were initially missing are re-inspected in-loop in case an alias folder becomes live.
    const preInspected = new Map(TARGETS.map((t) => [t.dir, inspectLink(workspace, library, t, name)]));

    // A folder the new agent set no longer needs may hold a copy the user edited. Without a
    // decision about it, only add: agents that were on stay on, so the record never claims "off"
    // for a folder that still has files in it.
    let agents = requestedAgents;
    let desiredDirs = desiredDirsFor(agents);
    const undecided = new Set();
    if (!modified) {
      for (const target of TARGETS) {
        const info = preInspected.get(target.dir);
        // An alias folder shows its primary folder's edited copy; that one is decided on its own.
        // (A second copy that is not wanted any more is left alone: its agent stays on.)
        if (info.userModified && !info.alias && !desiredDirs.has(target.dir) &&
            !redundantDirsFor(workspace, agents).includes(target.dir)) {
          undecided.add(target.dir);
          skillHadError = true;
          errors.push(mirrorModifiedError(name, info.path));
        }
      }
      if (undecided.size > 0) {
        agents = normalizeAgents([...prevAgents, ...requestedAgents]);
        desiredDirs = desiredDirsFor(agents);
      }
    }

    // Alias folders are reported once everything else is done: they show what their primary folder
    // holds afterwards, not what it held before this command changed it.
    const aliasTargets = [];
    for (const target of TARGETS) {
      const targetDirAbs = path.join(workspace, target.dir);
      const cachedInfo = preInspected.get(target.dir);
      const info = cachedInfo && cachedInfo.status !== 'missing' ? cachedInfo : inspectLink(workspace, library, target, name);

      // Aliased folder: everything happens in its primary folder (findTargetDirAlias).
      if (info.alias) {
        aliasTargets.push(target);
        continue;
      }

      if (undecided.has(target.dir)) {
        links[target.dir] = serializeLinkInfo(info, 'skipped_conflict');
        continue;
      }

      // The mode this folder really uses: a folder shared with a mirror folder holds mirrors
      // (effectiveTargetMode), whatever the table says for the target.
      const mode = info.mode;

      if (desiredDirs.has(target.dir)) {
        if (info.status === 'linked') {
          links[target.dir] = serializeLinkInfo(info, 'unchanged');
          continue;
        }

        if (info.status === 'missing') {
          try {
            if (mode === 'mirror') {
              const created = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
              undoSteps.push(() => removeManagedEntry(info.path, { isMirror: true }));
              links[target.dir] = serializeLinkInfo(created, 'created');
            } else {
              fs.mkdirSync(targetDirAbs, { recursive: true });
              fs.symlinkSync(expectedTarget, info.path, 'dir');
              undoSteps.push(() => removeManagedEntry(info.path, { isMirror: false }));
              links[target.dir] = serializeLinkInfo(
                { status: 'linked', owned: true, mode: 'symlink', path: info.path, target: expectedTarget },
                'created'
              );
            }
          } catch (err) {
            skillHadError = true;
            writeFailed.add(target.dir);
            const isConflict = err && (err.code === 'EEXIST' || err.code === 'ENOTDIR');
            const code = isConflict ? 'LINK_CONFLICT' : 'IO_ERROR';
            errors.push(
              makeError(code, `Failed to link ${name} at ${info.path}: ${err.message}`, {
                name,
                path: info.path,
              })
            );
            links[target.dir] = serializeLinkInfo(
              { status: 'conflict', owned: false, mode, path: info.path, detail: err.message },
              'conflict'
            );
          }
          continue;
        }

        // Mirror re-sync / legacy symlink migration when owned & broken (never if userModified/conflict)
        if (mode === 'mirror' && info.status === 'broken' && info.owned && !info.userModified) {
          try {
            const synced = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
            links[target.dir] = serializeLinkInfo(synced, 'created');
          } catch (err) {
            skillHadError = true;
            writeFailed.add(target.dir);
            errors.push(
              ioError(`Failed to sync mirror for ${name} at ${info.path}`, err, {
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

        // A symlink into the library in a folder shared with another target, which the record did
        // not say was in use for this skill, may be the user's own: only a recorded one is cleaned.
        if (info.legacySymlink && info.sharedFolder && !prevDirs.has(target.dir)) {
          links[target.dir] = serializeLinkInfo(info, 'unchanged');
          continue;
        }

        // A second copy goes only once the folder the agent reads has the skill.
        if (redundantDirsFor(workspace, agents).includes(target.dir) &&
            inspectLink(workspace, library, '.agents/skills', name).status !== 'linked') {
          links[target.dir] = serializeLinkInfo(info, 'unchanged');
          continue;
        }

        if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
          try {
            removeManagedEntry(info.path, {
              isMirror: mode === 'mirror',
              legacySymlink: Boolean(info.legacySymlink),
            });
            undoSteps.push(() => restoreEntry(info, targetDirAbs, name, expectedTarget));
            links[target.dir] = serializeLinkInfo(
              { status: 'missing', owned: false, mode, path: info.path },
              'removed'
            );
          } catch (err) {
            skillHadError = true;
            removalFailed = true;
            errors.push(
              ioError(`Failed to remove managed entry ${info.path}`, err, {
                name,
                path: info.path,
              })
            );
            links[target.dir] = serializeLinkInfo(info, 'error');
          }
          continue;
        }

        if (info.userModified && redundantDirsFor(workspace, agents).includes(target.dir)) {
          links[target.dir] = serializeLinkInfo(info, 'unchanged');
          continue;
        }

        if (info.userModified) {
          const settled = settleInWorkspace({ workspace, library, name, target, info, modified });
          links[target.dir] = settled.link;
          if (settled.error) {
            skillHadError = true;
            removalFailed = true;
            errors.push(settled.error);
          }
          continue;
        }

        // Unmanaged foreign entry in a non-desired target dir: leave untouched without error
        links[target.dir] = serializeLinkInfo(info, 'unchanged');
      }
    }

    for (const target of aliasTargets) {
      links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, name), 'shared');
    }

    // The record says what is on disk: an agent whose folder could not be written stays off, and one
    // whose folder could not be cleared (a file in it is open) stays on. (A stranger's folder of the
    // same name is different: the agent stays chosen and the card reports the conflict.)
    if (writeFailed.size > 0) agents = dropFailedAgents(workspace, library, name, agents, writeFailed);
    if (removalFailed) agents = normalizeAgents([...agents, ...agentsStillLinked(workspace, library, name, prevAgents)]);
    if (agents.length > 0) enabledMap[name] = [...agents];
    else delete enabledMap[name];
    mutatedRecord = true;
    results.push({ name, ok: !skillHadError, enabled: agents.length > 0, agents: [...agents], links });
  }

  // Until the write succeeds, the record is what it was.
  let savedRecord = oldRecord(rec);
  let gitExclude = { updated: false, path: null, entries: [] };

  if (mutatedRecord) {
    try {
      if (recordChanged(rec, enabledMap)) savedRecord = writeRecord(workspace, enabledMap);
    } catch (err) {
      errors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
      rollBack({ workspace, library, results, undo, record: rec.record.enabled, errors });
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

/**
 * `enable --modified restore`: put the library version back over the edited copies of skills that are
 * on here. The record, unedited folders and edited copies left where an agent is off stay as they are.
 */
function restoreEdited({ workspace, library, names, rec }) {
  const enabledMap = cloneEnabledMap(rec.record.enabled);
  const errors = [];
  const results = [];
  const settled = [];

  for (const name of new Set(names)) {
    if (!isValidSkillName(name) || !hasValidSkillInLibrary(library, name)) {
      errors.push(makeError('SKILL_NOT_FOUND', `Skill "${name}" not found in library`, { name }));
      results.push({ name, ok: false, enabled: false, agents: [], links: {} });
      continue;
    }
    const agents = enabledMap[name] || [];
    const before = errors.length;
    const used = dirsForAgentsIn(workspace, agents);
    // A second copy in a shared folder setup (redundantDirsFor) is only moved away: the folder its
    // agent reads already has the skill.
    for (const dir of [...used, ...redundantDirsFor(workspace, agents)]) {
      const info = inspectLink(workspace, library, dir, name);
      if (info.alias || !info.userModified) continue;
      const from = { workspace, target: dir };
      try {
        if (used.has(dir)) settled.push(restoreModifiedMirror(library, name, info.path, from));
        else if (inspectLink(workspace, library, '.agents/skills', name).status === 'linked') {
          settled.push(settleModifiedMirror(library, name, info.path, 'trash', from));
        }
      } catch (err) {
        if (err.settled) settled.push(err.settled);
        errors.push(ioError(`Failed to restore ${info.path}`, err, { name, path: info.path }));
      }
    }
    const links = {};
    for (const target of TARGETS) {
      links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, name));
    }
    results.push({ name, ok: errors.length === before, enabled: agents.length > 0, agents: [...agents], links });
  }

  let gitExclude = { updated: false, path: null, entries: [] };
  try {
    gitExclude = updateGitExclude(workspace, library);
  } catch (err) {
    errors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude: ${err.message}`));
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
      settled,
      record: oldRecord(rec),
      gitExclude,
      errors,
    },
  };
}

function dropFailedAgents(workspace, library, name, agents, writeFailed) {
  // Antigravity reads through .agents/skills unless it has its own folder in this set.
  const ownFolder = dirsForAgentsIn(workspace, agents).has('.agent/skills');
  return normalizeAgents(agents.filter((id) => {
    const reads = id === 'antigravity' && !ownFolder ? 'codex' : id;
    return ![...dirsForAgentsIn(workspace, [reads])].some((dir) => writeFailed.has(dir)) ||
      agentHasSkill(workspace, library, name, id);
  }));
}

function oldRecord(rec) {
  return {
    path: rec.path,
    exists: rec.exists,
    version: rec.record.version,
    enabled: normalizeEnabledMap(rec.record.enabled),
  };
}

function recordChanged(rec, enabledMap) {
  return rec.diskVersion === 1 ||
    JSON.stringify(normalizeEnabledMap(enabledMap)) !== JSON.stringify(normalizeEnabledMap(rec.record.enabled));
}

/** Make an entry that was just removed again (from the library, so as new as it gets). */
function restoreEntry(info, targetDirAbs, name, expectedTarget) {
  if (info.mode === 'mirror') buildAndInstallMirror(targetDirAbs, name, expectedTarget);
  else fs.symlinkSync(expectedTarget, info.path, 'dir');
}

/**
 * The record could not be written: put back what this command changed for the skills whose state the
 * record was to change, and report them as they were. An edited copy that was already moved to the
 * recycle bin or handed to the project (--modified) stays there.
 */
function rollBack({ workspace, library, results, undo, record, errors }) {
  for (const result of results) {
    const entry = undo.get(result.name);
    if (!entry) continue;
    const before = normalizeAgents(record[result.name] || []);
    for (const step of [...entry.steps].reverse()) {
      try {
        step();
      } catch (err) {
        errors.push(ioError(`Failed to undo a change to ${result.name}`, err, { name: result.name }));
      }
    }
    result.ok = false;
    result.enabled = before.length > 0;
    result.agents = before;
    for (const target of TARGETS) {
      if (result.links[target.dir]) {
        result.links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, result.name));
      }
    }
  }
}

/** Apply --modified to one edited project copy; returns the link entry and an error, if any. */
function settleInWorkspace({ workspace, library, name, target, info, modified }) {
  try {
    const { action } = settleModifiedMirror(library, name, info.path, modified, { workspace, target: target.dir });
    return { link: serializeLinkInfo(inspectLink(workspace, library, target, name), action) };
  } catch (err) {
    return {
      link: serializeLinkInfo(info, 'error'),
      error: ioError(`Failed to ${modified} the edited copy at ${info.path}`, err, {
        name,
        path: info.path,
      }),
    };
  }
}

export function cmdDisable({ workspace, library, names, modified }) {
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
  const undo = new Map();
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

    // Pre-inspect all target folders before removing anything.
    const preInspected = new Map(TARGETS.map((t) => [t.dir, inspectLink(workspace, library, t, name)]));

    // All or nothing: with an edited copy and no decision about it, switching off the other
    // folders and clearing the record used to leave a half-disabled skill that looked "off".
    // (An alias folder shows its primary folder's edited copy; that one counts once, as itself.)
    const edited = TARGETS.filter((t) => preInspected.get(t.dir).userModified && !preInspected.get(t.dir).alias);
    if (edited.length > 0 && !modified) {
      for (const target of TARGETS) {
        const info = preInspected.get(target.dir);
        const action = info.alias ? 'shared' : info.userModified ? 'skipped_conflict' : info.status === 'missing' ? 'absent' : 'unchanged';
        links[target.dir] = serializeLinkInfo(info, action);
      }
      for (const target of edited) errors.push(mirrorModifiedError(name, preInspected.get(target.dir).path));
      results.push({ name, ok: false, wasEnabled, enabled: wasEnabled, agents: prevAgents, links });
      continue;
    }
    const undoSteps = [];
    undo.set(name, { agents: prevAgents, steps: undoSteps });
    // An entry of ours that could not be removed is still in use: keep it recorded so the panel shows
    // it as on and the user can retry.
    let ownEntryLeft = false;
    // Reported at the end, as what the primary folder holds after this command.
    const aliasTargets = [];

    for (const target of TARGETS) {
      const info = preInspected.get(target.dir);

      // Aliased folder: its entry is removed through the primary folder (findTargetDirAlias).
      if (info.alias) {
        aliasTargets.push(target);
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
            isMirror: info.mode === 'mirror',
            legacySymlink: Boolean(info.legacySymlink),
          });
          const dirAbs = path.join(workspace, target.dir);
          undoSteps.push(() => restoreEntry(info, dirAbs, name, canonicalPath(getExpectedSkillDir(library, name))));
          links[target.dir] = serializeLinkInfo(
            { status: 'missing', owned: false, mode: info.mode, path: info.path },
            'removed'
          );
        } catch (err) {
          skillHadError = true;
          ownEntryLeft = true;
          errors.push(
            ioError(`Failed to remove managed entry ${info.path}`, err, {
              name,
              path: info.path,
            })
          );
          links[target.dir] = serializeLinkInfo(info, 'error');
        }
        continue;
      }

      if (info.userModified) {
        const settled = settleInWorkspace({ workspace, library, name, target, info, modified });
        links[target.dir] = settled.link;
        if (settled.error) {
          skillHadError = true;
          ownEntryLeft = true;
          errors.push(settled.error);
        }
        continue;
      }

      // Real file/dir or foreign symlink: NEVER touch, report it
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

    for (const target of aliasTargets) {
      links[target.dir] = serializeLinkInfo(inspectLink(workspace, library, target, name), 'shared');
    }

    if (ownEntryLeft && wasEnabled) {
      // The other folders are cleared already, so record only the agents that still have the skill.
      const left = agentsStillLinked(workspace, library, name, prevAgents);
      const agents = left.length > 0 ? left : prevAgents;
      enabledMap[name] = [...agents];
      results.push({ name, ok: false, wasEnabled, enabled: true, agents, links });
      continue;
    }
    delete enabledMap[name];
    results.push({ name, ok: !skillHadError, wasEnabled, enabled: false, agents: [], links });
  }

  let savedRecord = oldRecord(rec);
  let gitExclude = { updated: false, path: null, entries: [] };

  if (processedAnyValid) {
    if (rec.exists || initialCount !== Object.keys(enabledMap).length) {
      try {
        if (recordChanged(rec, enabledMap)) savedRecord = writeRecord(workspace, enabledMap);
      } catch (err) {
        errors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
        rollBack({ workspace, library, results, undo, record: rec.record.enabled, errors });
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
