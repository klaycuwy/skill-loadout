import fs from 'node:fs';
import path from 'node:path';
import {
  ALL_GLOBAL_TARGETS,
  EXIT_CODES,
  RECORD_FILENAME,
  TARGETS,
  globalTargetsFor,
} from '../constants.mjs';
import { canonicalPath, cmpAscii, ioError, makeError, pathsEqual, unlinkSyncSafe } from '../fs-utils.mjs';
import { getExpectedSkillDir, isSkillGlobalOff, readLibraryMeta, readLibrarySkills } from '../library.mjs';
import { readRecord } from '../record.mjs';
import { getTargetByDir, readWorkspaceRegistry, registerWorkspace } from '../registry.mjs';
import { buildAndInstallMirror } from '../mirror.mjs';
import {
  dirsForAgentsIn,
  effectiveTargetMode,
  entryPhysicalKey,
  inspectGlobalLink,
  inspectLink,
  inspectManagedTargetEntry,
  isGlobalEntryWanted,
  removeManagedEntry,
} from '../links.mjs';
import { syncGlobalSkills } from '../global-sync.mjs';
import { updateGitExclude } from '../git-exclude.mjs';
import { settleModifiedMirror } from '../modified.mjs';
import { cmdDisable } from './enable.mjs';
import { findStaleMirrorSkills, resyncSkillMirrors } from './resync.mjs';

// ---------------------------------------------------------------------------
// Doctor command
// ---------------------------------------------------------------------------

/** What to run about an edited copy, appended to its issue so the CLI output is actionable. */
function modifiedHint(name, isGlobal) {
  const cmd = isGlobal ? `global resolve ${name}` : `disable ${name}`;
  return `; decide with "orca-skill ${cmd} --modified trash|keep"`;
}

function scanDoctorIssues(workspace, library, record) {
  const libSkills = readLibrarySkills(library);
  const enabledMap = record.enabled || {};
  const enabledNames = Object.keys(enabledMap).sort(cmpAscii);
  const enabledSet = new Set(enabledNames);
  const issues = [];

  // 1. Check every skill listed in record.enabled
  for (const name of enabledNames) {
    const inLibrary = libSkills.has(name);
    // Including the primary folder of an aliased one: the entry of a shared folder lives there.
    const desiredDirs = dirsForAgentsIn(workspace, enabledMap[name]);

    if (!inLibrary) {
      issues.push({
        type: 'missing_from_library',
        code: 'SKILL_MISSING_FROM_LIBRARY',
        name,
        path: getExpectedSkillDir(library, name),
        message: `Skill "${name}" is enabled in ${RECORD_FILENAME} but missing from library`,
        fixable: false,
      });
    }

    for (const target of TARGETS) {
      const info = inspectLink(workspace, library, target, name);
      // Aliased folders mirror their primary folder, which is checked on its own.
      if (info.alias) continue;
      // What this folder really holds: mirrors in a folder shared with a mirror folder.
      const mode = info.mode;
      const modeFields = { mode };
      if (info.hardlinked !== undefined) modeFields.hardlinked = info.hardlinked;

      if (desiredDirs.has(target.dir)) {
        if (inLibrary) {
          if (info.status === 'linked') continue;
          if (info.status === 'missing') {
            issues.push({
              type: 'missing_link',
              code: 'MISSING_LINK',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              message: `Skill "${name}" is enabled in record but link is missing at ${info.path}`,
              fixable: true,
            });
          } else if (info.status === 'broken') {
            issues.push({
              type: 'broken_link',
              code: 'BROKEN_LINK',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              detail: info.detail,
              message: `Broken ${mode} for "${name}" at ${info.path} (${info.detail || 'broken'})`,
              fixable: Boolean(info.owned && !info.userModified),
              inRecord: true,
            });
          } else if (info.status === 'conflict') {
            issues.push({
              type: 'conflict',
              code: 'LINK_CONFLICT',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              detail: info.detail,
              ...(info.userModified ? { userModified: true } : {}),
              ...(info.possibleLeftover ? { possibleLeftover: true } : {}),
              message: `Conflict for "${name}" at ${info.path} (${info.detail || 'conflict'})${info.userModified ? modifiedHint(name, false) : ''}`,
              fixable: false,
            });
          }
        } else {
          // Skill missing from library: report dangling/broken/conflict links if any
          if (info.status === 'broken') {
            issues.push({
              type: 'broken_link',
              code: 'BROKEN_LINK',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              detail: info.detail,
              message: `Broken ${mode} for removed skill "${name}" at ${info.path}`,
              fixable: false,
            });
          } else if (info.status === 'conflict') {
            issues.push({
              type: 'conflict',
              code: 'LINK_CONFLICT',
              name,
              target: target.dir,
              ...modeFields,
              path: info.path,
              detail: info.detail,
              ...(info.userModified ? { userModified: true } : {}),
              ...(info.possibleLeftover ? { possibleLeftover: true } : {}),
              message: `Conflict for "${name}" at ${info.path} (${info.detail || 'conflict'})${info.userModified ? modifiedHint(name, false) : ''}`,
              fixable: false,
            });
          }
        }
      } else {
        // Target dir is not desired for this skill's agent set: flag stray managed entries we own
        if (info.status === 'missing') continue;
        // A symlink into the library in a shared folder that the record does not use for this skill
        // may be the user's own: nothing records it, so it is neither reported nor fixed.
        if (info.legacySymlink && info.sharedFolder) continue;
        if (info.userModified) {
          issues.push({
            type: 'conflict',
            code: 'LINK_CONFLICT',
            name,
            target: target.dir,
            ...modeFields,
            path: info.path,
            detail: info.detail || 'mirror modified by user',
            userModified: true,
            message: `Unneeded mirror for "${name}" at ${info.path} was modified by user; left untouched${modifiedHint(name, false)}`,
            fixable: false,
          });
        } else if (info.owned && info.status === 'broken') {
          issues.push({
            type: 'broken_link',
            code: 'BROKEN_LINK',
            name,
            target: target.dir,
            ...modeFields,
            path: info.path,
            detail: info.detail,
            message: `Broken unneeded library ${mode} at ${info.path}`,
            fixable: true,
            inRecord: false,
          });
        } else if (info.owned && info.status === 'linked') {
          issues.push({
            type: 'unrecorded_link',
            code: 'UNRECORDED_LINK',
            name,
            target: target.dir,
            ...modeFields,
            path: info.path,
            message: `Library ${mode} at ${info.path} is not enabled for this target in ${RECORD_FILENAME}`,
            fixable: true,
            inRecord: false,
          });
        }
      }
    }
  }

  // 2. Scan target directories for OUR managed entries (symlinks or mirrors) not listed in record.enabled
  for (const target of TARGETS) {
    const dirPath = path.join(workspace, target.dir);
    let dirents;
    try {
      dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      if (enabledSet.has(d.name)) continue;
      const check = inspectManagedTargetEntry(workspace, library, target, d.name);
      if (!check.managed) continue;
      // A symlink into the library in a folder that is a mirror folder only because it is shared
      // may have been made by hand, and nothing records it: leave it alone.
      if (check.sharedFolderSymlink) continue;

      const mode = check.mode;
      const modeFields = { mode };
      if (check.hardlinked !== undefined) modeFields.hardlinked = check.hardlinked;

      if (check.userModified) {
        issues.push({
          type: 'conflict',
          code: 'LINK_CONFLICT',
          name: d.name,
          target: target.dir,
          ...modeFields,
          path: check.path,
          detail: check.detail || 'mirror modified by user',
          userModified: true,
          message: `Unrecorded mirror at ${check.path} was modified by user; left untouched${modifiedHint(d.name, false)}`,
          fixable: false,
        });
      } else if (check.broken) {
        issues.push({
          type: 'broken_link',
          code: 'BROKEN_LINK',
          name: d.name,
          target: target.dir,
          ...modeFields,
          path: check.path,
          detail: check.detail,
          message: `Broken unrecorded library ${mode} at ${check.path}`,
          fixable: true,
          inRecord: false,
        });
      } else {
        issues.push({
          type: 'unrecorded_link',
          code: 'UNRECORDED_LINK',
          name: d.name,
          target: target.dir,
          ...modeFields,
          path: check.path,
          message: `Library ${mode} at ${check.path} is not listed in ${RECORD_FILENAME}`,
          fixable: true,
          inRecord: false,
        });
      }
    }
  }

  return issues;
}

function scanGlobalDoctorIssues(library, home, metaData) {
  const libSkills = readLibrarySkills(library);
  const desiredNames = Array.from(libSkills.keys())
    .filter((name) => globalTargetsFor(metaData, name).length > 0)
    .sort(cmpAscii);
  const desiredSet = new Set(desiredNames);
  const issues = [];

  // 1. Check desired global skills across the selected global dirs
  for (const name of desiredNames) {
    // Global folders that are one physical folder hold one entry: report it once.
    const seenEntries = new Set();
    for (const gTarget of globalTargetsFor(metaData, name)) {
      const info = inspectGlobalLink(home, library, gTarget, name);
      const modeFields = { mode: info.mode };
      if (info.status !== 'linked') {
        const entryKey = entryPhysicalKey(home, gTarget.relDir, name);
        if (seenEntries.has(entryKey)) continue;
        seenEntries.add(entryKey);
      }
      if (info.hardlinked !== undefined) modeFields.hardlinked = info.hardlinked;

      if (info.status === 'linked') continue;
      if (info.status === 'missing') {
        issues.push({
          type: 'missing_link',
          code: 'MISSING_LINK',
          scope: 'global',
          name,
          target: gTarget.key,
          ...modeFields,
          path: info.path,
          message: `Global skill "${name}" is missing link at ${info.path}`,
          fixable: true,
        });
      } else if (info.status === 'broken') {
        issues.push({
          type: 'broken_link',
          code: 'BROKEN_LINK',
          scope: 'global',
          name,
          target: gTarget.key,
          ...modeFields,
          path: info.path,
          detail: info.detail,
          message: `Broken global ${info.mode} for "${name}" at ${info.path} (${info.detail || 'broken'})`,
          fixable: Boolean(info.owned && !info.userModified),
        });
      } else if (info.status === 'conflict') {
        issues.push({
          type: 'conflict',
          code: 'LINK_CONFLICT',
          scope: 'global',
          name,
          target: gTarget.key,
          ...modeFields,
          path: info.path,
          detail: info.detail,
          ...(info.userModified ? { userModified: true } : {}),
          ...(info.possibleLeftover ? { possibleLeftover: true } : {}),
          message: `Global conflict for "${name}" at ${info.path} (${info.detail || 'conflict'})${info.userModified ? modifiedHint(name, true) : ''}`,
          fixable: false,
        });
      }
    }
  }

  // 2. Scan global dirs for OUR managed entries that are not desired (never touch/flag foreign entries)
  for (const gTarget of ALL_GLOBAL_TARGETS) {
    const dirPath = path.join(home, gTarget.relDir);
    let dirents;
    try {
      dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      if (desiredSet.has(d.name) && isGlobalEntryWanted(home, gTarget, d.name, globalTargetsFor(metaData, d.name))) continue;

      const check = inspectManagedTargetEntry(
        home,
        library,
        { dir: gTarget.relDir, mode: gTarget.mode },
        d.name
      );
      if (!check.managed) continue;
      // See the project scan above: a symlink in a shared folder may be the user's own.
      if (check.sharedFolderSymlink) continue;

      const modeFields = { mode: check.mode };
      if (check.hardlinked !== undefined) modeFields.hardlinked = check.hardlinked;

      if (check.userModified) {
        issues.push({
          type: 'conflict',
          code: 'LINK_CONFLICT',
          scope: 'global',
          name: d.name,
          target: gTarget.key,
          ...modeFields,
          path: check.path,
          detail: check.detail || 'mirror modified by user',
          userModified: true,
          message: `Global mirror at ${check.path} is no longer global and was modified by user; left untouched${modifiedHint(d.name, true)}`,
          fixable: false,
        });
      } else if (check.broken) {
        issues.push({
          type: 'broken_link',
          code: 'BROKEN_LINK',
          scope: 'global',
          name: d.name,
          target: gTarget.key,
          ...modeFields,
          path: check.path,
          detail: check.detail,
          message: `Broken stale global library ${check.mode} at ${check.path}`,
          fixable: true,
        });
      } else {
        issues.push({
          type: 'unrecorded_link',
          code: 'UNRECORDED_LINK',
          scope: 'global',
          name: d.name,
          target: gTarget.key,
          ...modeFields,
          path: check.path,
          message: isSkillGlobalOff(metaData, d.name)
            ? `Global library ${check.mode} at ${check.path} belongs to a skill that is turned off globally`
            : `Global library ${check.mode} at ${check.path} is not in any global category`,
          fixable: true,
        });
      }
    }
  }

  return issues;
}

export function cmdDoctor({ workspace, library, home, fix, modified }) {
  let rec = readRecord(workspace);
  if (!rec.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'doctor',
        workspace,
        library,
        fix,
        healthy: false,
        targets: TARGETS,
        issues: [],
        fixed: [],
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
        command: 'doctor',
        workspace,
        library,
        fix,
        healthy: false,
        targets: TARGETS,
        issues: [],
        fixed: [],
        errors: [metaRes.error],
      },
    };
  }

  const fixed = [];
  const runtimeErrors = [];
  let gitExclude = { updated: false, path: null, entries: [] };
  let globalSyncResult = null;

  if (fix) {
    // `--fix --modified` first settles every edited copy, exactly like `disable --modified` (this
    // workspace) and `global resolve --modified` (global folders) would, one skill at a time. A
    // plain --fix leaves edited copies alone and only reports them.
    if (modified) {
      const editedNames = [
        ...new Set(scanDoctorIssues(workspace, library, rec.record).filter((i) => i.userModified).map((i) => i.name)),
      ];
      const action = modified === 'trash' ? 'trashed_modified' : 'kept_modified';
      if (editedNames.length > 0) {
        const { payload } = cmdDisable({ workspace, library, names: editedNames, modified });
        runtimeErrors.push(...payload.errors.filter((e) => e.code !== 'LINK_CONFLICT'));
        for (const res of payload.results) {
          for (const [dir, link] of Object.entries(res.links)) {
            if (link.action === 'trashed' || link.action === 'kept') {
              fixed.push({ action, name: res.name, target: dir, mode: link.mode, path: link.path });
            }
          }
        }
        const after = readRecord(workspace);
        if (after.ok) rec = after;
      }
      for (const issue of scanGlobalDoctorIssues(library, home, metaRes.data)) {
        if (!issue.userModified) continue;
        try {
          settleModifiedMirror(library, issue.name, issue.path, modified, { target: issue.target });
          fixed.push({ action, scope: 'global', name: issue.name, target: issue.target, mode: issue.mode, path: issue.path });
        } catch (err) {
          runtimeErrors.push(
            ioError(`Failed to ${modified} the edited copy at ${issue.path}`, err, { name: issue.name, path: issue.path })
          );
        }
      }
    }

    // Then refresh stale mirrors across ALL registered workspaces and global targets
    const libSkills = readLibrarySkills(library);
    const reg = readWorkspaceRegistry(library);
    const regWorkspaces = reg.ok ? reg.workspaces : [];
    const extraWorkspaces = rec.exists ? [workspace] : [];
    const staleNames = findStaleMirrorSkills({
      library,
      home,
      libSkills,
      metaData: metaRes.data,
      extraWorkspaces,
      workspaces: regWorkspaces,
    });
    for (const staleName of staleNames) {
      const resynced = resyncSkillMirrors(library, home, staleName, {
        extraWorkspaces,
        onlyStale: true,
        metaData: metaRes.data,
        workspaces: regWorkspaces,
      });
      for (const item of resynced.rebuilt) {
        const entry = {
          action: 'recreated_link',
          name: staleName,
          target: item.target,
          mode: item.mode,
          ...(item.hardlinked !== undefined ? { hardlinked: item.hardlinked } : {}),
          path: item.path,
        };
        if (item.scope === 'global') {
          entry.scope = 'global';
        } else if (item.workspace && !pathsEqual(item.workspace, workspace)) {
          entry.scope = 'workspace';
          entry.workspace = item.workspace;
        }
        fixed.push(entry);
      }
      for (const item of resynced.removed) {
        fixed.push({
          action: 'removed_link',
          name: staleName,
          target: item.target,
          mode: item.mode,
          path: item.path,
          ...(pathsEqual(item.workspace, workspace) ? {} : { scope: 'workspace', workspace: item.workspace }),
        });
      }
      for (const err of resynced.errors) {
        if (err.code !== 'LINK_CONFLICT') {
          runtimeErrors.push(err);
        }
      }
    }

    // Run global sync next (also cleans now-global skills from registered workspaces + current workspace if recorded)
    globalSyncResult = syncGlobalSkills(library, home, metaRes.data, {
      extraWorkspaces: rec.exists ? [workspace] : [],
    });
    for (const item of globalSyncResult.linked) {
      fixed.push({
        action: 'created_link',
        scope: 'global',
        name: item.name,
        target: item.dir,
        mode: item.mode,
        ...(item.hardlinked !== undefined ? { hardlinked: item.hardlinked } : {}),
        path: item.path,
      });
    }
    for (const item of globalSyncResult.removed) {
      fixed.push({
        action: 'removed_link',
        scope: 'global',
        name: item.name,
        target: item.dir,
        mode: item.mode,
        path: item.path,
      });
    }
    for (const err of globalSyncResult.errors) {
      if (err.code !== 'LINK_CONFLICT') {
        runtimeErrors.push(err);
      }
    }

    // Re-read record in case global sync cleaned now-global skills from this workspace
    const refreshedRec = readRecord(workspace);
    if (refreshedRec.ok) {
      rec = refreshedRec;
    } else {
      runtimeErrors.push(refreshedRec.error);
    }

    const initialIssues = scanDoctorIssues(workspace, library, rec.record);
    for (const issue of initialIssues) {
      if (!issue.fixable) continue;
      const target = getTargetByDir(issue.target);
      if (!target) continue;
      // A folder shared with a mirror folder holds mirrors (effectiveTargetMode).
      const targetMode = effectiveTargetMode(workspace, target.dir, target.mode);

      if (issue.type === 'missing_link') {
        const expectedTarget = canonicalPath(getExpectedSkillDir(library, issue.name));
        try {
          if (targetMode === 'mirror') {
            const created = buildAndInstallMirror(path.dirname(issue.path), issue.name, expectedTarget);
            fixed.push({
              action: 'created_link',
              name: issue.name,
              target: issue.target,
              mode: 'mirror',
              hardlinked: created.hardlinked,
              path: issue.path,
            });
          } else {
            fs.mkdirSync(path.dirname(issue.path), { recursive: true });
            fs.symlinkSync(expectedTarget, issue.path, 'dir');
            fixed.push({
              action: 'created_link',
              name: issue.name,
              target: issue.target,
              mode: 'symlink',
              path: issue.path,
            });
          }
        } catch (err) {
          runtimeErrors.push(ioError(`Failed to create ${targetMode} ${issue.path}`, err, { name: issue.name, path: issue.path }));
        }
      } else if (issue.type === 'broken_link' && issue.inRecord) {
        // Re-sync mirror or migrate legacy symlink for an enabled skill
        const expectedTarget = canonicalPath(getExpectedSkillDir(library, issue.name));
        const info = inspectLink(workspace, library, target, issue.name);
        if (targetMode === 'mirror' && info.owned && !info.userModified) {
          try {
            const synced = buildAndInstallMirror(path.dirname(issue.path), issue.name, expectedTarget);
            fixed.push({
              action: 'recreated_link',
              name: issue.name,
              target: issue.target,
              mode: 'mirror',
              hardlinked: synced.hardlinked,
              path: issue.path,
            });
          } catch (err) {
            runtimeErrors.push(ioError(`Failed to sync mirror ${issue.path}`, err, { name: issue.name, path: issue.path }));
          }
        } else if (targetMode === 'symlink' && info.owned) {
          // Our own link that leads nowhere: make it anew.
          try {
            unlinkSyncSafe(issue.path);
            fs.symlinkSync(expectedTarget, issue.path, 'dir');
            fixed.push({ action: 'recreated_link', name: issue.name, target: issue.target, mode: 'symlink', path: issue.path });
          } catch (err) {
            runtimeErrors.push(ioError(`Failed to repair ${issue.path}`, err, { name: issue.name, path: issue.path }));
          }
        }
      } else if (issue.type === 'unrecorded_link' || issue.type === 'broken_link') {
        // Double-check it is still managed and unmodified before removing
        const check = inspectManagedTargetEntry(workspace, library, target, issue.name);
        if (check.managed && !check.userModified) {
          try {
            removeManagedEntry(issue.path, { isMirror: check.isMirror, legacySymlink: check.legacySymlink });
            fixed.push({
              action: 'removed_link',
              name: issue.name,
              target: issue.target,
              mode: check.mode,
              path: issue.path,
            });
          } catch (err) {
            runtimeErrors.push(ioError(`Failed to remove ${check.mode} ${issue.path}`, err, { name: issue.name, path: issue.path }));
          }
        }
      }
    }

    try {
      registerWorkspace(library, workspace);
    } catch {
      // best-effort registry update
    }

    try {
      gitExclude = updateGitExclude(workspace, library);
    } catch (err) {
      runtimeErrors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude: ${err.message}`));
    }
  }

  const remainingIssues = [
    ...scanDoctorIssues(workspace, library, rec.record),
    ...scanGlobalDoctorIssues(library, home, metaRes.data),
  ];
  const errors = [
    ...runtimeErrors,
    ...remainingIssues.map((iss) =>
      makeError(iss.code, iss.message, { name: iss.name, path: iss.path })
    ),
  ];

  const healthy = remainingIssues.length === 0 && runtimeErrors.length === 0;
  const exitCode =
    runtimeErrors.length > 0
      ? EXIT_CODES.FAILURE
      : remainingIssues.length > 0
        ? EXIT_CODES.PARTIAL
        : EXIT_CODES.OK;

  const payload = {
    ok: healthy,
    command: 'doctor',
    workspace,
    library,
    fix,
    healthy,
    targets: TARGETS,
    record: {
      path: rec.path,
      exists: rec.exists,
      version: rec.record.version,
      enabled: rec.record.enabled,
    },
    issues: remainingIssues.map(({ code: _code, inRecord: _inRecord, ...rest }) => rest),
    fixed,
    gitExclude,
    errors,
  };
  if (globalSyncResult) {
    payload.globalSync = {
      globalCategories: globalSyncResult.globalCategories,
      linked: globalSyncResult.linked,
      removed: globalSyncResult.removed,
      conflicts: globalSyncResult.conflicts,
      workspacesCleaned: globalSyncResult.workspacesCleaned,
    };
  }

  return {
    exitCode,
    payload,
  };
}
