import fs from 'node:fs';
import path from 'node:path';
import { ALL_GLOBAL_TARGETS, GLOBAL_TARGETS, TARGETS, globalTargetsFor } from './constants.mjs';
import { canonicalPath, cmpAscii, ioError, makeError, pathsEqual } from './fs-utils.mjs';
import {
  getExpectedSkillDir,
  getGlobalCategoriesFromMeta,
  isSkillGlobal,
  readLibrarySkills,
} from './library.mjs';
import { cloneEnabledMap, readRecord, writeRecord } from './record.mjs';
import { readWorkspaceRegistry } from './registry.mjs';
import { buildAndInstallMirror } from './mirror.mjs';
import {
  agentsStillLinked,
  inspectGlobalLink,
  inspectLink,
  inspectManagedTargetEntry,
  isGlobalEntryWanted,
  realpathOrNull,
  removeManagedEntry,
} from './links.mjs';
import { updateGitExclude } from './git-exclude.mjs';

/**
 * Keep only the sync errors that belong to the command that triggered a full global sync.
 *
 * A full sync re-checks every global skill. A LINK_CONFLICT about some *other* skill (for example
 * one that rewrote its own ~/.agents/skills mirror while updating itself) is state that already
 * existed before this command ran. Counting it as this command's failure made `remove` report
 * ok:false after the skill was already in .trash/, so the panel kept showing the deleted card.
 * Those conflicts stay listed in `globalSync.conflicts`; only real errors (IO_ERROR etc.) and
 * conflicts about `name` itself still fail the command.
 */
export function dropUnrelatedConflicts(errors, name) {
  return errors.filter((e) => e.code !== 'LINK_CONFLICT' || e.name === name);
}

/**
 * Synchronize global skills in the 3 global user-level directories and clean up
 * project-level enablement of now-global skills in registered workspaces.
 */
export function syncGlobalSkills(libraryRoot, homeDir, metaData, { extraWorkspaces = [], onlyName, ensureOnly = false, cleanWorkspaces = !onlyName } = {}) {
  const globalCategories = getGlobalCategoriesFromMeta(metaData);
  const candidates = onlyName ? [onlyName] : Array.from(readLibrarySkills(libraryRoot).keys());
  const desiredNames = candidates
    .filter((name) => globalTargetsFor(metaData, name).length > 0)
    .sort(cmpAscii);
  const desiredSet = new Set(desiredNames);

  const linked = [];
  const removed = [];
  const conflicts = [];
  const workspacesCleaned = [];
  const errors = [];

  // 1. Ensure links/mirrors in the selected global dirs for every desired global skill
  for (const name of desiredNames) {
    const expectedTarget = canonicalPath(getExpectedSkillDir(libraryRoot, name));
    const gTargets = globalTargetsFor(metaData, name);
    for (const gTarget of gTargets) {
      // Inspected one by one: global folders that are one physical folder share their entries, so
      // what an earlier target just created must not be created again for the next one.
      const info = inspectGlobalLink(homeDir, libraryRoot, gTarget, name);
      const targetDirAbs = path.join(homeDir, gTarget.relDir);

      if (info.status === 'linked') {
        continue;
      }

      if (info.status === 'missing') {
        try {
          // `info.mode`: the folder holds mirrors when it is one folder with a mirror folder.
          if (info.mode === 'mirror') {
            const created = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
            linked.push({
              name,
              dir: gTarget.key,
              mode: 'mirror',
              hardlinked: created.hardlinked,
              path: created.path,
            });
          } else {
            fs.mkdirSync(targetDirAbs, { recursive: true });
            fs.symlinkSync(expectedTarget, info.path, 'dir');
            linked.push({
              name,
              dir: gTarget.key,
              mode: 'symlink',
              path: info.path,
            });
          }
        } catch (err) {
          const isConflict = err && (err.code === 'EEXIST' || err.code === 'ENOTDIR');
          if (isConflict) {
            conflicts.push({ name, dir: gTarget.key, path: info.path, detail: err.message });
            errors.push(
              makeError('LINK_CONFLICT', `Global conflict for "${name}" at ${info.path}: ${err.message}`, {
                name,
                path: info.path,
              })
            );
          } else {
            errors.push(
              makeError('IO_ERROR', `Failed to link global skill "${name}" at ${info.path}: ${err.message}`, {
                name,
                path: info.path,
              })
            );
          }
        }
        continue;
      }

      if (info.status === 'broken' && info.owned && !info.userModified) {
        try {
          if (info.mode === 'mirror') {
            const synced = buildAndInstallMirror(targetDirAbs, name, expectedTarget);
            linked.push({
              name,
              dir: gTarget.key,
              mode: 'mirror',
              hardlinked: synced.hardlinked,
              path: synced.path,
            });
          } else {
            fs.unlinkSync(info.path);
            fs.symlinkSync(expectedTarget, info.path, 'dir');
            linked.push({
              name,
              dir: gTarget.key,
              mode: 'symlink',
              path: info.path,
            });
          }
        } catch (err) {
          errors.push(
            ioError(`Failed to repair global ${info.mode} for "${name}" at ${info.path}`, err, {
              name,
              path: info.path,
            })
          );
        }
        continue;
      }

      // Foreign entry or user-modified mirror: NEVER touch, report conflict
      conflicts.push({ name, dir: gTarget.key, path: info.path, detail: info.detail || info.status });
      errors.push(
        makeError(
          'LINK_CONFLICT',
          `Global conflict for "${name}" at ${info.path} (${info.detail || info.status}); left untouched`,
          { name, path: info.path }
        )
      );
    }
  }

  // 2. Remove OUR OWN global entries that are no longer desired (never touch foreign entries!)
  for (const gTarget of ensureOnly ? [] : ALL_GLOBAL_TARGETS) {
    const dirPath = path.join(homeDir, gTarget.relDir);
    let dirents;
    try {
      dirents = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      if (onlyName && onlyName !== d.name) continue;
      if (desiredSet.has(d.name) && isGlobalEntryWanted(homeDir, gTarget, d.name, globalTargetsFor(metaData, d.name))) continue;

      const check = inspectManagedTargetEntry(
        homeDir,
        libraryRoot,
        { dir: gTarget.relDir, mode: gTarget.mode },
        d.name
      );
      if (!check.managed) continue;
      // A symlink into the library in a folder that is a mirror folder only because it is shared may
      // be the user's own, and no global category records it any more: leave it alone.
      if (check.sharedFolderSymlink) continue;

      if (check.userModified) {
        conflicts.push({
          name: d.name,
          dir: gTarget.key,
          path: check.path,
          detail: check.detail || 'mirror modified by user',
        });
        errors.push(
          makeError(
            'LINK_CONFLICT',
            `Left user-modified global mirror untouched at ${check.path} (${check.detail || 'mirror modified by user'})`,
            { name: d.name, path: check.path }
          )
        );
        continue;
      }

      try {
        removeManagedEntry(check.path, { isMirror: check.isMirror, legacySymlink: check.legacySymlink });
        removed.push({
          name: d.name,
          dir: gTarget.key,
          mode: check.mode,
          path: check.path,
        });
      } catch (err) {
        errors.push(
          ioError(`Failed to remove global managed entry ${check.path}`, err, {
            name: d.name,
            path: check.path,
          })
        );
      }
    }
  }

  // 3. Clean up project-level enablement of now-global skills in registered workspaces.
  //
  // Only skills whose global entries are really in place in *every* global folder are cleaned.
  // A global folder can already hold a foreign entry with the same name (for example the user's
  // own ~/.claude/skills/<name>); step 1 then reports a conflict and leaves it alone. Cleaning the
  // workspace anyway removed the library version there while nothing global replaced it, and the
  // skill could not be re-enabled per workspace either (SKILL_IS_GLOBAL) (v1.0.0 review A#5).
  // With `onlyName` only that skill is a candidate, so `cleanWorkspaces` touches no other.
  const fullyGlobal = desiredNames.filter((name) =>
    cleanWorkspaces && isSkillGlobal(metaData, name) && GLOBAL_TARGETS.every((gTarget) => inspectGlobalLink(homeDir, libraryRoot, gTarget, name).status === 'linked')
  );
  const homeReal = realpathOrNull(homeDir);
  if (fullyGlobal.length > 0) {
    const regRes = readWorkspaceRegistry(libraryRoot, { pruneWrite: true });
    if (!regRes.ok) {
      errors.push(regRes.error);
    } else {
      const wsSet = new Set(regRes.workspaces);
      for (const extraWs of extraWorkspaces) {
        if (!extraWs) continue;
        try {
          if (fs.statSync(extraWs).isDirectory()) {
            wsSet.add(fs.realpathSync(extraWs));
          }
        } catch {
          // ignore non-existent extra workspace
        }
      }
      const workspacesToCheck = Array.from(wsSet).sort(cmpAscii);

      for (const wsPath of workspacesToCheck) {
        let wsIsDir = false;
        try {
          wsIsDir = fs.statSync(wsPath).isDirectory();
        } catch {
          wsIsDir = false;
        }
        if (!wsIsDir) continue;
        // A workspace opened at the home folder has the global folders as its own target
        // folders; "cleaning" it would delete the global entries just created.
        if (homeReal !== null && pathsEqual(canonicalPath(wsPath), homeReal)) continue;

        const wsRec = readRecord(wsPath);
        if (!wsRec.ok) {
          errors.push(wsRec.error);
          continue;
        }

        const nextEnabled = cloneEnabledMap(wsRec.record.enabled);
        const cleanedSkills = [];
        let recordChanged = false;
        let linksRemoved = false;

        for (const skillName of fullyGlobal) {
          const inRecord = Object.prototype.hasOwnProperty.call(nextEnabled, skillName);
          let removedAnyLink = false;
          let removalFailed = false;

          // A project copy the user edited needs their decision first (disable --modified). Until
          // then the whole skill stays as it is here: clearing only the record used to orphan
          // the edited folder.
          const infos = TARGETS.map((target) => ({ target, info: inspectLink(wsPath, libraryRoot, target, skillName) }));
          const edited = infos.filter(({ info }) => info.userModified && !info.alias);
          for (const { info } of edited) {
            errors.push(
              makeError(
                'LINK_CONFLICT',
                `Left user-modified project mirror untouched at ${info.path} (${info.detail || 'mirror modified by user'})`,
                { name: skillName, path: info.path }
              )
            );
          }
          if (edited.length > 0) continue;

          for (const { target, info } of infos) {
            if (info.status === 'missing') continue;

            if (info.owned && !info.userModified && (info.status === 'linked' || info.status === 'broken')) {
              try {
                removeManagedEntry(info.path, {
                  isMirror: info.mode === 'mirror',
                  legacySymlink: Boolean(info.legacySymlink),
                });
                removedAnyLink = true;
                linksRemoved = true;
              } catch (err) {
                removalFailed = true;
                errors.push(
                  ioError(`Failed to remove project link ${info.path}`, err, {
                    name: skillName,
                    path: info.path,
                  })
                );
              }
            }
          }

          if (inRecord) {
            // Copies that could not be removed stay recorded; the next sync tries them again.
            const left = removalFailed ? agentsStillLinked(wsPath, libraryRoot, skillName, nextEnabled[skillName]) : [];
            if (left.length > 0) nextEnabled[skillName] = left;
            else delete nextEnabled[skillName];
            recordChanged = true;
          }

          if (inRecord || removedAnyLink) {
            cleanedSkills.push(skillName);
          }
        }

        if (cleanedSkills.length > 0) {
          if (recordChanged || wsRec.exists) {
            try {
              writeRecord(wsPath, nextEnabled);
            } catch (err) {
              errors.push(makeError('IO_ERROR', `Failed to write ${wsRec.path}: ${err.message}`, { path: wsRec.path }));
            }
          }
          if (linksRemoved || recordChanged) {
            try {
              updateGitExclude(wsPath, libraryRoot);
            } catch (err) {
              errors.push(makeError('GIT_EXCLUDE_ERROR', `Failed to update git info/exclude in ${wsPath}: ${err.message}`));
            }
          }
          workspacesCleaned.push({ workspace: wsPath, skills: cleanedSkills });
        }
      }
    }
  }

  return {
    globalCategories,
    linked,
    removed,
    conflicts,
    workspacesCleaned,
    errors,
  };
}

export function serializeLinkInfo(info, action) {
  const obj = { status: info.status, mode: info.mode || 'symlink', path: info.path };
  if (info.hardlinked !== undefined) obj.hardlinked = info.hardlinked;
  // Lets the panel offer "trash" / "keep" instead of parsing `detail`.
  if (info.userModified) obj.userModified = true;
  // An alias folder: the folder it is the same as. It shows that folder's state, not its own.
  if (info.aliasOf !== undefined) obj.aliasOf = info.aliasOf;
  if (info.possibleLeftover) obj.possibleLeftover = true;
  if (action !== undefined) obj.action = action;
  if (info.target !== undefined) obj.target = info.target;
  if (info.detail !== undefined) obj.detail = info.detail;
  return obj;
}
