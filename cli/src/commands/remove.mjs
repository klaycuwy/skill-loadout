import fs from 'node:fs';
import path from 'node:path';
import {
  ALL_GLOBAL_TARGETS,
  EXIT_CODES,
  META_VERSION,
  SKILL_FILENAME,
  SKILL_NAME_RE,
  TARGETS,
} from '../constants.mjs';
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
  allocateTrashPath,
  getExpectedSkillDir,
  getMetaPath,
  hasValidSkillInLibrary,
  readLibraryMeta,
  writeLibraryMeta,
  writeTrashMetaBestEffort,
} from '../library.mjs';
import { cloneEnabledMap, readRecord, writeRecord } from '../record.mjs';
import { readWorkspaceRegistry } from '../registry.mjs';
import { agentsStillLinked, inspectGlobalLink, inspectLink, physicalEntryPath, removeManagedEntry } from '../links.mjs';
import { dropUnrelatedConflicts, syncGlobalSkills } from '../global-sync.mjs';
import { updateGitExclude } from '../git-exclude.mjs';
import { settleModifiedMirror } from '../modified.mjs';
import { chooseExitCode } from './list.mjs';

// ---------------------------------------------------------------------------
// Remove command
// ---------------------------------------------------------------------------

export function cmdRemove({ workspace, library, home, name, dryRun, modified }) {
  if (!name) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name: null,
        dryRun,
        workspaces: [],
        trashedTo: null,
        errors: [makeError('USAGE_ERROR', 'remove requires a skill name')],
      },
    };
  }

  if (!isValidSkillName(name)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: [],
        trashedTo: null,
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
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: [],
        trashedTo: null,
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

  // (v1.0.0 review A#8) Validate meta.json before touching anything: remove later runs
  // global sync from this metadata, and a silent fallback would strip every global link.
  const metaRes = readLibraryMeta(library);
  if (!metaRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: [],
        trashedTo: null,
        errors: [metaRes.error],
      },
    };
  }

  // Precheck reads must not prune workspaces.json if removal ends up blocked (v1.0.0 review A#7).
  const regRes = readWorkspaceRegistry(library, { pruneWrite: false });
  if (!regRes.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: [],
        trashedTo: null,
        errors: [regRes.error],
      },
    };
  }

  // Affected workspaces = registry U current workspace
  const affectedSet = new Set(regRes.workspaces);
  affectedSet.add(canonicalPath(workspace));
  const affectedWorkspaces = Array.from(affectedSet).sort(cmpAscii);

  const wsReports = [];
  const blockingWorkspaces = [];
  const wsPlans = [];
  // Every copy the user edited, in all workspaces and global folders, so that the caller can show
  // them and ask once. With --modified they no longer block: they are trashed or kept instead.
  const modifiedCopies = [];
  const settled = [];

  // (v1.0.0 review A#7) Read-only precheck over every affected workspace before any
  // mutation, so a blocker in one workspace leaves all the others untouched too.
  for (const wsPath of affectedWorkspaces) {
    let wsIsDir = false;
    try {
      wsIsDir = fs.statSync(wsPath).isDirectory();
    } catch {
      wsIsDir = false;
    }
    if (!wsIsDir) {
      wsReports.push({ path: wsPath, present: false, action: 'missing' });
      continue;
    }

    const rec = readRecord(wsPath);
    if (!rec.ok) {
      wsReports.push({ path: wsPath, present: false, action: 'error', errors: [rec.error] });
      blockingWorkspaces.push({ path: wsPath, errors: [rec.error] });
      continue;
    }

    // An alias folder only shows its primary folder's entry, which is handled as itself.
    const targetInfos = TARGETS.map((target) => ({
      target,
      info: inspectLink(wsPath, library, target, name),
    })).filter(({ info }) => !info.alias);
    const inRecord = Object.prototype.hasOwnProperty.call(rec.record.enabled, name);
    const hasOurEntry = targetInfos.some(({ info }) => info.owned || info.userModified);
    const present = inRecord || hasOurEntry;

    if (!present) {
      wsReports.push({ path: wsPath, present: false, action: 'not_present' });
      continue;
    }

    for (const { target, info } of targetInfos) {
      if (info.userModified) {
        modifiedCopies.push({ scope: 'workspace', workspace: wsPath, target: target.dir, path: info.path });
      }
    }
    const modErrors = targetInfos
      .filter(({ info }) => info.userModified && !modified)
      .map(({ info }) =>
        makeError(
          'LINK_CONFLICT',
          `Mirror modified by user at ${info.path} (${info.detail || 'mirror modified by user'})`,
          { name, path: info.path }
        )
      );
    if (modErrors.length > 0) {
      wsReports.push({ path: wsPath, present: true, action: 'error', errors: modErrors });
      blockingWorkspaces.push({ path: wsPath, errors: modErrors });
    } else {
      const report = { path: wsPath, present: true, action: 'would_disable' };
      wsReports.push(report);
      wsPlans.push({ wsPath, rec, inRecord, targetInfos, report });
    }
  }

  // Also precheck our managed global entries for <name> before mutating anything
  const globalTargetInfos = ALL_GLOBAL_TARGETS.map((gTarget) => ({
    gTarget,
    info: inspectGlobalLink(home, library, gTarget, name),
  }));
  const globalBlockingErrors = [];
  const globalRemoved = [];
  for (const { gTarget, info } of globalTargetInfos) {
    // A workspace opened at the home folder was already listed above with the same path.
    // By the physical entry: global folders that are one folder show one copy under several paths.
    if (info.userModified && !modifiedCopies.some((m) => physicalEntryPath(m.path) === physicalEntryPath(info.path))) {
      modifiedCopies.push({ scope: 'global', workspace: null, target: gTarget.key, path: info.path });
    }
  }

  if (blockingWorkspaces.length === 0) {
    // Check if any global mirror is user-modified before removing any global link
    const reported = new Set();
    for (const { info } of globalTargetInfos) {
      if (info.userModified && !modified) {
        // Once per physical copy (see above).
        const key = physicalEntryPath(info.path);
        if (reported.has(key)) continue;
        reported.add(key);
        globalBlockingErrors.push(
          makeError(
            'LINK_CONFLICT',
            dryRun
              ? `Global mirror modified by user at ${info.path} (${info.detail || 'mirror modified by user'})`
              : `Left user-modified global mirror untouched at ${info.path} (${info.detail || 'mirror modified by user'})`,
            { name, path: info.path }
          )
        );
      }
    }
  }

  const blockedResult = () => {
    // The panel shows only this top error, so it has to say which file is in the way.
    const reason = (errs) => {
      const busy = errs.find((e) => e.code === 'FILE_IN_USE');
      return busy ? `: ${busy.message}` : '';
    };
    const errors =
      blockingWorkspaces.length > 0
        ? [
            makeError(
              'REMOVE_BLOCKED',
              `Cannot remove skill "${name}": cleanup blocked in workspace ${blockingWorkspaces[0].path}${reason(blockingWorkspaces[0].errors)}`,
              { name, path: blockingWorkspaces[0].path }
            ),
          ]
        : [
            makeError(
              'REMOVE_BLOCKED',
              `Cannot remove skill "${name}": global cleanup blocked at ${globalBlockingErrors[0].path}${reason(globalBlockingErrors)}`,
              { name, path: globalBlockingErrors[0].path }
            ),
          ];
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun,
        workspaces: wsReports,
        modified: modifiedCopies,
        settled,
        trashedTo: null,
        errors,
      },
    };
  };

  if (blockingWorkspaces.length > 0 || globalBlockingErrors.length > 0) {
    return blockedResult();
  }

  if (dryRun) {
    return {
      exitCode: EXIT_CODES.OK,
      payload: {
        ok: true,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun: true,
        workspaces: wsReports,
        modified: modifiedCopies,
        trashedTo: null,
        errors: [],
      },
    };
  }

  // Prune stale workspace registry entries only after prechecks pass (v1.0.0 review A#7).
  if (regRes.pruned.length > 0) {
    readWorkspaceRegistry(library, { pruneWrite: true });
  }

  // Real run: perform disable logic in each prechecked workspace
  for (const plan of wsPlans) {
    const { wsPath, rec, inRecord, targetInfos, report } = plan;
    const wsBlockingErrors = [];
    for (const { target, info } of targetInfos) {
      if (info.status === 'missing') continue;

      if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
        try {
          removeManagedEntry(info.path, {
            isMirror: info.mode === 'mirror',
            legacySymlink: Boolean(info.legacySymlink),
          });
        } catch (err) {
          wsBlockingErrors.push(
            ioError(`Failed to remove managed entry ${info.path}`, err, {
              name,
              path: info.path,
            })
          );
        }
        continue;
      }

      if (info.userModified) {
        try {
          settled.push(settleModifiedMirror(library, name, info.path, modified, { workspace: wsPath, target: target.dir }));
        } catch (err) {
          wsBlockingErrors.push(
            ioError(`Failed to ${modified || 'remove'} the edited copy at ${info.path}`, err, { name, path: info.path })
          );
        }
        continue;
      }

      // Conflicts that are NOT ours (unmanaged real dir/file or foreign symlink) do NOT block and are left untouched
    }

    if (rec.exists || inRecord) {
      try {
        const nextEnabled = cloneEnabledMap(rec.record.enabled);
        // Copies that could not be removed stay recorded, so the record matches the disk.
        const left = wsBlockingErrors.length > 0 ? agentsStillLinked(wsPath, library, name, nextEnabled[name] || []) : [];
        if (left.length > 0) nextEnabled[name] = left;
        else delete nextEnabled[name];
        writeRecord(wsPath, nextEnabled);
      } catch (err) {
        wsBlockingErrors.push(makeError('IO_ERROR', `Failed to write ${rec.path}: ${err.message}`, { path: rec.path }));
      }
    }

    try {
      updateGitExclude(wsPath, library);
    } catch (err) {
      wsBlockingErrors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude: ${err.message}`));
    }

    if (wsBlockingErrors.length > 0) {
      report.action = 'error';
      report.errors = wsBlockingErrors;
      blockingWorkspaces.push({ path: wsPath, errors: wsBlockingErrors });
      break;
    }

    report.action = 'disabled';
  }

  if (blockingWorkspaces.length === 0 && globalBlockingErrors.length === 0) {
    for (const { gTarget } of globalTargetInfos) {
      // Inspected again: a workspace opened at the home folder shares these folders.
      const info = inspectGlobalLink(home, library, gTarget, name);
      if (info.status === 'missing') continue;
      if (info.userModified) {
        try {
          if (!modified) throw new Error('it was edited just now');
          settled.push(settleModifiedMirror(library, name, info.path, modified, { target: gTarget.key }));
        } catch (err) {
          globalBlockingErrors.push(
            ioError(`Failed to ${modified || 'remove'} the edited copy at ${info.path}`, err, { name, path: info.path })
          );
        }
        continue;
      }
      if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
        try {
          removeManagedEntry(info.path, {
            isMirror: info.mode === 'mirror',
            legacySymlink: Boolean(info.legacySymlink),
          });
          globalRemoved.push({ name, dir: gTarget.key, mode: info.mode, path: info.path });
        } catch (err) {
          globalBlockingErrors.push(
            ioError(`Failed to remove global managed entry ${info.path}`, err, {
              name,
              path: info.path,
            })
          );
        }
      }
      // Foreign/unmanaged entries in global dirs do NOT block and are left untouched
    }
  }

  if (blockingWorkspaces.length > 0 || globalBlockingErrors.length > 0) {
    return blockedResult();
  }

  // Capture existing metadata before trashing so trash restore can bring back tags & source
  const prevSkillMeta =
    metaRes.data.skills && Object.prototype.hasOwnProperty.call(metaRes.data.skills, name)
      ? metaRes.data.skills[name]
      : null;

  // Move <lib>/skills/<name> to <lib>/.trash/<name>-<YYYYMMDDTHHMMSSZ> (rename; never rm)
  const skillDir = getExpectedSkillDir(library, name);
  let trashedTo = null;
  try {
    const ts = formatTimestamp();
    const alloc = allocateTrashPath(library, name, ts);
    renameDirSync(skillDir, alloc.path);
    trashedTo = canonicalPath(alloc.path);
    writeTrashMetaBestEffort(library, alloc.id, {
      name,
      trashedAt: new Date().toISOString(),
      reason: 'remove',
      meta: prevSkillMeta,
    });
  } catch (err) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'remove',
        workspace,
        library,
        name,
        dryRun: false,
        workspaces: wsReports,
        trashedTo: null,
        errors: [ioError(`Failed to move "${name}" to trash`, err, { name, path: skillDir })],
      },
    };
  }

  // Delete skill entry from meta.json (preserving other skills, globalCategories, and unknown keys).
  // metaRes was validated before any mutation (v1.0.0 review A#8).
  let latestMetaData = metaRes.data;
  if (metaRes.exists && metaRes.data.skills && Object.prototype.hasOwnProperty.call(metaRes.data.skills, name)) {
    const nextData = { ...metaRes.data, version: META_VERSION, skills: { ...metaRes.data.skills } };
    delete nextData.skills[name];
    try {
      writeLibraryMeta(library, nextData);
      latestMetaData = nextData;
    } catch (err) {
      return {
        exitCode: EXIT_CODES.FAILURE,
        payload: {
          ok: false,
          command: 'remove',
          workspace,
          library,
          name,
          dryRun: false,
          workspaces: wsReports,
          trashedTo,
          errors: [makeError('IO_ERROR', `Skill trashed to ${trashedTo} but failed updating meta.json: ${err.message}`, { name, path: getMetaPath(library) })],
        },
      };
    }
  }

  // Automatically run global sync afterwards
  const syncRes = syncGlobalSkills(library, home, latestMetaData);
  // The skill is already in .trash/: conflicts of unrelated skills must not turn that into a failure.
  const errors = dropUnrelatedConflicts(syncRes.errors, name);
  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'remove',
      workspace,
      library,
      name,
      dryRun: false,
      workspaces: wsReports,
      settled,
      trashedTo,
      globalRemoved,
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
