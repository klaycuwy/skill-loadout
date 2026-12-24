import fs from 'node:fs';
import path from 'node:path';
import { MIRROR_MARKER_FILENAME, SKILL_FILENAME } from './constants.mjs';
import { formatTimestamp, makeError, renameSyncSafe, rmDirBestEffort, unlinkSyncSafe } from './fs-utils.mjs';
import { allocateTrashPath, readLibraryMeta, writeTrashMetaBestEffort } from './library.mjs';
import { readMirrorMarker, safeRemoveDirectory } from './mirror.mjs';

// ---------------------------------------------------------------------------
// Mirrors the user has edited
//
// Nothing ever discards such a mirror on its own. Commands that would have to delete it stop with
// MIRROR_MODIFIED (or REMOVE_BLOCKED) until the user picks one of two outcomes:
//   trash: the edited folder moves to <lib>/.trash/ and can be restored from there;
//   keep:  the folder stays where it is and becomes the project's own (only our marker is
//          removed), so it is never managed, resynced or in the way of `remove` again.
// ---------------------------------------------------------------------------

export const MODIFIED_CHOICES = Object.freeze(['trash', 'keep']);
export const MODIFIED_TRASH_REASON = 'modified-mirror';

export function mirrorModifiedError(name, mirrorPath) {
  return makeError(
    'MIRROR_MODIFIED',
    `The copy of "${name}" at ${mirrorPath} was edited, so nothing was changed. Run again with --modified trash (move it to the trash) or --modified keep (leave it to the project)`,
    { name, path: mirrorPath }
  );
}

/** Move a folder, falling back to copy + delete when the trash is on another file system. */
function moveDirectory(src, dst) {
  try {
    renameSyncSafe(src, dst);
  } catch (err) {
    if (!err || err.code !== 'EXDEV') throw err;
    try {
      fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    } catch (copyErr) {
      // The original is still complete; do not leave half a copy in the trash.
      rmDirBestEffort(dst);
      throw copyErr;
    }
    safeRemoveDirectory(src);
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
  moveDirectory(mirrorPath, alloc.path);
  try {
    // The marker describes a mirror; a restored skill must not carry it into the library.
    unlinkSyncSafe(path.join(alloc.path, MIRROR_MARKER_FILENAME));
  } catch {
    // harmless leftover: library scans skip a marker at the top level
  }
  return { action: 'trashed', path: mirrorPath, trashId: alloc.id };
}

/** Trash entries normally need a SKILL.md; an edited copy is kept even when the user deleted it. */
export function hasSkillFile(entryDir) {
  try {
    return fs.statSync(path.join(entryDir, SKILL_FILENAME)).isFile();
  } catch {
    return false;
  }
}
