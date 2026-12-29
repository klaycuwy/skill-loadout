import fs from 'node:fs';
import path from 'node:path';
import { EXIT_CODES, globalTargetsFor } from '../constants.mjs';
import {
  canonicalPath,
  cmpAscii,
  isValidSkillName,
  ioError,
  makeError,
  pathsEqual,
  unlinkSyncSafe,
} from '../fs-utils.mjs';
import { getExpectedSkillDir, readLibraryMeta, readLibrarySkills } from '../library.mjs';
import { readRecord } from '../record.mjs';
import { getTargetByDir, readWorkspaceRegistry } from '../registry.mjs';
import { buildAndInstallMirror } from '../mirror.mjs';
import {
  dirsForAgentsIn,
  effectiveTargetMode,
  entryPhysicalKey,
  inspectGlobalLink,
  inspectLink,
  isStaleMirrorInfo,
  redundantCopies,
  removeManagedEntry,
} from '../links.mjs';
import { updateGitExclude } from '../git-exclude.mjs';
import { chooseExitCode } from './list.mjs';

// ---------------------------------------------------------------------------
// Resync command (rebuild mirror copies after external library sync)
// ---------------------------------------------------------------------------

function collectUniqueWorkspaces(baseWorkspaces, extraWorkspaces) {
  const result = [];
  for (const ws of [...(baseWorkspaces || []), ...(extraWorkspaces || [])]) {
    if (!ws) continue;
    const canon = canonicalPath(ws);
    if (result.some((existing) => pathsEqual(existing, canon))) continue;
    try {
      if (fs.statSync(canon).isDirectory()) result.push(canon);
    } catch {
      // skip missing/inaccessible workspace
    }
  }
  return result;
}

/**
 * Rebuild mirrors (and optionally missing/broken symlinks) for a single library skill across all
 * registered workspaces and active global targets.
 *
 * Two phases: every location is inspected before any mirror is rebuilt, so all copies are judged
 * against the same state (hard-linked mirrors made by older versions still share their files).
 */
export function resyncSkillMirrors(
  library,
  home,
  name,
  { extraWorkspaces = [], onlyStale = false, metaData = null, workspaces = null } = {}
) {
  const errors = [];
  const rebuilt = [];
  const removed = [];

  let resolvedWorkspaces = workspaces;
  if (!resolvedWorkspaces) {
    const reg = readWorkspaceRegistry(library);
    if (reg.ok) {
      resolvedWorkspaces = reg.workspaces;
    } else {
      errors.push(reg.error);
      resolvedWorkspaces = [];
    }
  }
  const allWorkspaces = collectUniqueWorkspaces(resolvedWorkspaces, extraWorkspaces);

  let resolvedMeta = metaData;
  if (!resolvedMeta) {
    const metaRes = readLibraryMeta(library);
    if (metaRes.ok) {
      resolvedMeta = metaRes.data;
    } else {
      errors.push(metaRes.error);
      resolvedMeta = { version: 1, globalCategories: [], skills: {} };
    }
  }

  // Phase 1: inspect every workspace and global target before mutating any mirror.
  const plan = [];

  for (const ws of allWorkspaces) {
    const rec = readRecord(ws);
    if (!rec.ok) {
      errors.push(rec.error);
      continue;
    }
    const agents = rec.record.enabled[name];
    if (!Array.isArray(agents) || agents.length === 0) continue;

    // Through the primary folder of an aliased one, which is where the entry lives.
    for (const dir of dirsForAgentsIn(ws, agents)) {
      const target = getTargetByDir(dir);
      if (!target) continue;
      // A folder shared with a mirror folder holds mirrors (effectiveTargetMode).
      const wsMode = effectiveTargetMode(ws, dir, target.mode);
      if (onlyStale && wsMode !== 'mirror') continue;

      const info = inspectLink(ws, library, target, name);
      if (info.alias || info.status === 'linked') continue;

      if (onlyStale) {
        if (isStaleMirrorInfo(info)) {
          plan.push({
            scope: 'workspace',
            workspace: ws,
            target,
            mode: 'mirror',
            targetDirAbs: path.join(ws, target.dir),
            path: info.path,
            wasMissing: false,
            info,
          });
        } else if (info.status === 'conflict') {
          errors.push(
            makeError(
              'LINK_CONFLICT',
              `Conflict at ${info.path} (${info.detail || info.status}); left untouched`,
              { name, path: info.path }
            )
          );
        }
        continue;
      }

      if (wsMode === 'mirror') {
        if (info.status === 'missing' || (info.status === 'broken' && info.owned && !info.userModified)) {
          plan.push({
            scope: 'workspace',
            workspace: ws,
            target,
            mode: 'mirror',
            targetDirAbs: path.join(ws, target.dir),
            path: info.path,
            wasMissing: info.status === 'missing',
            info,
          });
        } else {
          errors.push(
            makeError(
              'LINK_CONFLICT',
              `Conflict at ${info.path} (${info.detail || info.status}); left untouched`,
              { name, path: info.path }
            )
          );
        }
      } else {
        if (info.status === 'missing' || (info.status === 'broken' && info.owned)) {
          plan.push({
            scope: 'workspace',
            workspace: ws,
            target,
            mode: 'symlink',
            targetDirAbs: path.join(ws, target.dir),
            path: info.path,
            wasMissing: info.status === 'missing',
            info,
          });
        } else {
          errors.push(
            makeError(
              'LINK_CONFLICT',
              `Conflict at ${info.path} (${info.detail || info.status}); left untouched`,
              { name, path: info.path }
            )
          );
        }
      }
    }
  }

  // Second copies (see redundantCopies), removed after the rebuilds.
  const extra = [];
  for (const ws of allWorkspaces) {
    const rec = readRecord(ws);
    if (!rec.ok) continue;
    for (const { dir, info } of redundantCopies(ws, library, name, rec.record.enabled[name] || [])) {
      extra.push({ workspace: ws, dir, info });
    }
  }

  // Global folders that are one physical folder hold one entry: deal with it once.
  const globalSeen = new Set();
  for (const gTarget of globalTargetsFor(resolvedMeta, name)) {
    if (onlyStale && effectiveTargetMode(home, gTarget.relDir, gTarget.mode) !== 'mirror') continue;

    const info = inspectGlobalLink(home, library, gTarget, name);
    if (info.status === 'linked') continue;
    const globalKey = entryPhysicalKey(home, gTarget.relDir, name);
    if (globalSeen.has(globalKey)) continue;
    globalSeen.add(globalKey);

    if (onlyStale) {
      if (isStaleMirrorInfo(info)) {
        plan.push({
          scope: 'global',
          gTarget,
          mode: 'mirror',
          targetDirAbs: path.join(home, gTarget.relDir),
          path: info.path,
          wasMissing: false,
          info,
        });
      } else if (info.status === 'conflict') {
        errors.push(
          makeError(
            'LINK_CONFLICT',
            `Global conflict for "${name}" at ${info.path} (${info.detail || info.status}); left untouched`,
            { name, path: info.path }
          )
        );
      }
      continue;
    }

    if (info.status === 'missing' || (info.status === 'broken' && info.owned && !info.userModified)) {
      plan.push({
        scope: 'global',
        gTarget,
        mode: info.mode,
        targetDirAbs: path.join(home, gTarget.relDir),
        path: info.path,
        wasMissing: info.status === 'missing',
        info,
      });
    } else {
      errors.push(
        makeError(
          'LINK_CONFLICT',
          `Global conflict for "${name}" at ${info.path} (${info.detail || info.status}); left untouched`,
          { name, path: info.path }
        )
      );
    }
  }

  // Phase 2: execute all approved rebuilds after every location has been judged.
  const expectedTarget = canonicalPath(getExpectedSkillDir(library, name));
  const workspacesToExclude = new Set();

  for (const item of plan) {
    try {
      if (item.mode === 'mirror') {
        const synced = buildAndInstallMirror(item.targetDirAbs, name, expectedTarget);
        rebuilt.push({
          scope: item.scope,
          ...(item.workspace ? { workspace: item.workspace } : {}),
          target: item.scope === 'global' ? item.gTarget.key : item.target.dir,
          mode: 'mirror',
          hardlinked: synced.hardlinked,
          path: synced.path,
        });
      } else {
        if (item.info.status === 'broken') {
          unlinkSyncSafe(item.path);
        }
        fs.mkdirSync(item.targetDirAbs, { recursive: true });
        fs.symlinkSync(expectedTarget, item.path, 'dir');
        rebuilt.push({
          scope: item.scope,
          ...(item.workspace ? { workspace: item.workspace } : {}),
          target: item.scope === 'global' ? item.gTarget.key : item.target.dir,
          mode: 'symlink',
          path: item.path,
        });
      }
      if (item.scope === 'workspace' && item.wasMissing) {
        workspacesToExclude.add(item.workspace);
      }
    } catch (err) {
      errors.push(
        ioError(`Failed to sync ${item.mode} for "${name}" at ${item.path}`, err, { name, path: item.path })
      );
    }
  }

  for (const { workspace, dir, info } of extra) {
    // Listed before the rebuilds: one that failed leaves this copy as the only readable one.
    if (inspectLink(workspace, library, '.agents/skills', name).status !== 'linked') continue;
    try {
      removeManagedEntry(info.path, { isMirror: true, legacySymlink: Boolean(info.legacySymlink) });
      removed.push({ workspace, target: dir, mode: info.mode, path: info.path });
      workspacesToExclude.add(workspace);
    } catch (err) {
      errors.push(ioError(`Failed to remove the second copy of "${name}" at ${info.path}`, err, { name, path: info.path }));
    }
  }

  for (const ws of workspacesToExclude) {
    try {
      updateGitExclude(ws, library);
    } catch {
      // best-effort git exclude refresh
    }
  }

  return { rebuilt, removed, errors };
}

/**
 * Find library skills that have at least one stale mirror across registered workspaces,
 * optional extra workspaces, or active global targets.
 */
export function findStaleMirrorSkills({
  library,
  home,
  libSkills,
  metaData,
  extraWorkspaces = [],
  workspaces = null,
}) {
  const stale = new Set();

  let resolvedWorkspaces = workspaces;
  if (!resolvedWorkspaces) {
    const reg = readWorkspaceRegistry(library, { pruneWrite: false });
    resolvedWorkspaces = reg.ok ? reg.workspaces : [];
  }
  const allWorkspaces = collectUniqueWorkspaces(resolvedWorkspaces, extraWorkspaces);

  for (const ws of allWorkspaces) {
    const rec = readRecord(ws);
    if (!rec.ok) continue;
    for (const [name, agents] of Object.entries(rec.record.enabled)) {
      if (!libSkills.has(name) || stale.has(name)) continue;
      if (redundantCopies(ws, library, name, agents).length > 0) {
        stale.add(name);
        continue;
      }
      for (const dir of dirsForAgentsIn(ws, agents)) {
        const target = getTargetByDir(dir);
        if (!target || effectiveTargetMode(ws, dir, target.mode) !== 'mirror') continue;
        const info = inspectLink(ws, library, target, name);
        if (isStaleMirrorInfo(info)) {
          stale.add(name);
          break;
        }
      }
    }
  }

  for (const name of libSkills.keys()) {
    if (stale.has(name)) continue;
    for (const gTarget of globalTargetsFor(metaData, name)) {
      if (effectiveTargetMode(home, gTarget.relDir, gTarget.mode) !== 'mirror') continue;
      const gInfo = inspectGlobalLink(home, library, gTarget, name);
      if (isStaleMirrorInfo(gInfo)) {
        stale.add(name);
        break;
      }
    }
  }

  return Array.from(stale).sort(cmpAscii);
}

export function cmdResync({ workspace, library, home, names, stale = false }) {
  const libSkills = readLibrarySkills(library);
  const explicitNames = names && names.length > 0 ? [...new Set(names)] : null;
  if (explicitNames) {
    const invalid = explicitNames.filter((n) => !isValidSkillName(n));
    if (invalid.length > 0) {
      return {
        exitCode: EXIT_CODES.USAGE,
        payload: {
          ok: false,
          command: 'resync',
          workspace,
          library,
          ...(stale ? { stale: true } : {}),
          synced: [],
          errors: invalid.map((n) => makeError('INVALID_NAME', `Invalid skill name "${n}"`, { name: n })),
        },
      };
    }
  }

  const extraWorkspaces = [];
  if (workspace) {
    const wsRec = readRecord(workspace);
    if (wsRec.ok && wsRec.exists) extraWorkspaces.push(workspace);
  }

  const reg = readWorkspaceRegistry(library);
  const errors = [];
  const workspaces = reg.ok ? reg.workspaces : [];
  if (!reg.ok) errors.push(reg.error);

  const metaRes = readLibraryMeta(library);
  const metaData = metaRes.ok ? metaRes.data : { version: 1, globalCategories: [], skills: {} };
  if (!metaRes.ok) errors.push(metaRes.error);

  const targets = explicitNames
    ? explicitNames
    : stale
      ? findStaleMirrorSkills({ library, home, libSkills, metaData, extraWorkspaces, workspaces })
      : Array.from(libSkills.keys()).sort(cmpAscii);

  const synced = [];
  for (const name of targets) {
    if (!libSkills.has(name)) {
      errors.push(makeError('SKILL_NOT_FOUND', `Skill "${name}" not found in library`, { name }));
      continue;
    }
    const res = resyncSkillMirrors(library, home, name, {
      extraWorkspaces,
      onlyStale: stale,
      metaData,
      workspaces,
    });
    errors.push(...res.errors);
    if (!stale || res.rebuilt.length > 0 || res.removed.length > 0) {
      synced.push(name);
    }
  }

  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'resync',
      workspace,
      library,
      ...(stale ? { stale: true } : {}),
      synced,
      errors,
    },
  };
}
