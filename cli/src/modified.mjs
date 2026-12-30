import fs from 'node:fs';
import path from 'node:path';
import { MIRROR_MARKER_FILENAME, SKILL_FILENAME } from './constants.mjs';
import {
  canonicalPath,
  formatTimestamp,
  makeError,
  renameDirSync,
  rmDirBestEffort,
  unlinkSyncSafe,
} from './fs-utils.mjs';
import {
  allocateTrashPath,
  getExpectedSkillDir,
  readLibraryMeta,
  removeTrashMetaBestEffort,
  writeTrashMetaBestEffort,
} from './library.mjs';
import { buildAndInstallMirror, readMirrorMarker, removeMirrorDirectory } from './mirror.mjs';

// ---------------------------------------------------------------------------
// Mirrors the user has edited
//
// Nothing ever discards such a mirror on its own. Commands that would have to delete it stop with
// MIRROR_MODIFIED (or REMOVE_BLOCKED) until the user picks one of two outcomes (a third, `restore`,
// is `trash` with the library version put back in the same place; see restoreModifiedMirror):
//   trash: the edited folder moves to <lib>/.trash/ and can be restored from there;
//   keep:  the folder stays where it is and becomes the project's own (only our marker is
//          removed), so it is never managed, resynced or in the way of `remove` again.
// ---------------------------------------------------------------------------

export const MODIFIED_CHOICES = Object.freeze(['trash', 'keep', 'restore']);
export const MODIFIED_TRASH_REASON = 'modified-mirror';

export function mirrorModifiedError(name, mirrorPath) {
  return makeError(
    'MIRROR_MODIFIED',
    `The copy of "${name}" at ${mirrorPath} was edited, so nothing was changed. Run again with --modified trash (move it to the trash) or --modified keep (leave it to the project)`,
    { name, path: mirrorPath }
  );
}

/**
 * Move a folder, falling back to copy + delete when the trash is on another file system. If it
 * fails, the original is complete and there is no copy in the trash.
 */
function moveDirectory(src, dst) {
  try {
    renameDirSync(src, dst);
  } catch (err) {
    if (!err || err.code !== 'EXDEV') throw err;
    try {
      fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
      // Fails before it deletes anything when a file is open.
      removeMirrorDirectory(src);
    } catch (moveErr) {
      rmDirBestEffort(dst);
      throw moveErr;
    }
  }
}

/**
 * Apply the user's choice to one edited mirror (already identified by an inspection with
 * `userModified`). Returns { action: 'trashed' | 'kept', path, trashId? }; throws on I/O errors.
 */
export function settleModifiedMirror(library, name, mirrorPath, choice, { workspace = null, target = null } = {}) {
  // Look again right before acting: the inspection may be older than another program's change.
  const st = fs.lstatSync(mirrorPath);
  if (st.isSymbolicLink() || !st.isDirectory() || !readMirrorMarker(mirrorPath).valid) {
    throw new Error('it is no longer a managed copy');
  }
  if (choice === 'keep') {
    unlinkSyncSafe(path.join(mirrorPath, MIRROR_MARKER_FILENAME));
    return { action: 'kept', path: mirrorPath };
  }
  const alloc = allocateTrashPath(library, name, formatTimestamp());
  const metaRes = readLibraryMeta(library);
  // Written first: an entry without SKILL.md is only recognised in the trash by its sidecar.
  writeTrashMetaBestEffort(library, alloc.id, {
    name,
    reason: MODIFIED_TRASH_REASON,
    meta: metaRes.ok ? metaRes.data.skills[name] : null,
    from: { workspace, target, path: mirrorPath },
  });
  try {
    moveDirectory(mirrorPath, alloc.path);
  } catch (err) {
    removeTrashMetaBestEffort(library, alloc.id);
    throw err;
  }
  try {
    // The marker describes a mirror; a restored skill must not carry it into the library.
    unlinkSyncSafe(path.join(alloc.path, MIRROR_MARKER_FILENAME));
  } catch {
    // harmless leftover: library scans skip a marker at the top level
  }
  return { action: 'trashed', path: mirrorPath, trashId: alloc.id };
}

/**
 * Put the library version back where an edited copy is; the edited copy goes to the recycle bin. The
 * new copy is built first, so a failure leaves the edited one in place. Should the very last rename
 * fail, `err.settled` says that the edited copy is in the recycle bin already.
 */
export function restoreModifiedMirror(library, name, mirrorPath, from) {
  let settled = null;
  try {
    buildAndInstallMirror(path.dirname(mirrorPath), name, canonicalPath(getExpectedSkillDir(library, name)), {
      beforeSwap: () => {
        settled = settleModifiedMirror(library, name, mirrorPath, 'trash', from);
      },
    });
  } catch (err) {
    if (settled) err.settled = settled;
    throw err;
  }
  return settled;
}

/** Trash entries normally need a SKILL.md; an edited copy is kept even when the user deleted it. */
export function hasSkillFile(entryDir) {
  try {
    return fs.statSync(path.join(entryDir, SKILL_FILENAME)).isFile();
  } catch {
    return false;
  }
}
