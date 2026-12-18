import fs from 'node:fs';
import path from 'node:path';
import { MIRROR_MARKER_FILENAME, SKILL_FILENAME, TARGETS } from './constants.mjs';
import {
  canonicalPath,
  knownMissing,
  pathsEqual,
  realpathSyncNative,
  unlinkSyncSafe,
  writeFileAtomic,
} from './fs-utils.mjs';
import { getExpectedSkillDir, getLibrarySkillsDir, hasValidSkillInLibrary } from './library.mjs';
import { getTargetByDir, sha256File } from './registry.mjs';
import {
  isMarkerAllHardlinked,
  isToolGeneratedEntry,
  readMirrorMarker,
  safeRemoveDirectory,
  scanLibrarySkillTree,
} from './mirror.mjs';
import { isPathInside } from './commands/import.mjs';

// ---------------------------------------------------------------------------
// Symlink & Mirror inspection / ownership checks
// ---------------------------------------------------------------------------

function inspectSymlinkLink(workspace, libraryRoot, targetDir, skillName) {
  const linkPath = path.join(workspace, targetDir, skillName);
  if (knownMissing(linkPath)) {
    return { status: 'missing', owned: false, mode: 'symlink', path: linkPath };
  }
  const expectedTarget = canonicalPath(getExpectedSkillDir(libraryRoot, skillName));
  let lstat;
  try {
    lstat = fs.lstatSync(linkPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: 'missing', owned: false, mode: 'symlink', path: linkPath };
    }
    if (err && err.code === 'ENOTDIR') {
      return {
        status: 'conflict',
        owned: false,
        mode: 'symlink',
        path: linkPath,
        detail: 'parent path component is not a directory',
      };
    }
    throw err;
  }

  if (!lstat.isSymbolicLink()) {
    const kind = lstat.isDirectory() ? 'existing directory' : lstat.isFile() ? 'existing file' : 'existing non-symlink entry';
    return { status: 'conflict', owned: false, mode: 'symlink', path: linkPath, detail: kind };
  }

  const rawTarget = fs.readlinkSync(linkPath);
  const resolvedLexical = canonicalPath(path.resolve(path.dirname(linkPath), rawTarget));

  // Try resolving the symlink target on disk
  let targetStat;
  try {
    targetStat = fs.statSync(linkPath);
  } catch {
    // Dangling / broken symlink (ENOENT or ELOOP)
    if (pathsEqual(resolvedLexical, expectedTarget)) {
      return {
        status: 'broken',
        owned: true,
        mode: 'symlink',
        path: linkPath,
        target: rawTarget,
        detail: 'dangling symlink to library skill',
      };
    }
    return {
      status: 'conflict',
      owned: false,
      mode: 'symlink',
      path: linkPath,
      target: rawTarget,
      detail: 'foreign broken symlink',
    };
  }

  let realTarget;
  try {
    realTarget = realpathSyncNative(linkPath);
  } catch {
    realTarget = resolvedLexical;
  }

  if (pathsEqual(realTarget, expectedTarget)) {
    if (!targetStat.isDirectory()) {
      return {
        status: 'broken',
        owned: true,
        mode: 'symlink',
        path: linkPath,
        target: rawTarget,
        detail: 'library skill target is not a directory',
      };
    }
    // Check SKILL.md exists inside target
    const mdPath = path.join(realTarget, SKILL_FILENAME);
    try {
      if (!fs.statSync(mdPath).isFile()) {
        return {
          status: 'broken',
          owned: true,
          mode: 'symlink',
          path: linkPath,
          target: rawTarget,
          detail: 'library skill missing SKILL.md',
        };
      }
    } catch {
      return {
        status: 'broken',
        owned: true,
        mode: 'symlink',
        path: linkPath,
        target: rawTarget,
        detail: 'library skill missing SKILL.md',
      };
    }
    return { status: 'linked', owned: true, mode: 'symlink', path: linkPath, target: rawTarget };
  }

  return {
    status: 'conflict',
    owned: false,
    mode: 'symlink',
    path: linkPath,
    target: rawTarget,
    detail: 'foreign symlink',
  };
}

function inspectMirrorLink(workspace, libraryRoot, targetDir, skillName) {
  const linkPath = path.join(workspace, targetDir, skillName);
  if (knownMissing(linkPath)) {
    return { status: 'missing', owned: false, mode: 'mirror', path: linkPath };
  }
  const expectedTarget = canonicalPath(getExpectedSkillDir(libraryRoot, skillName));
  let lstat;
  try {
    lstat = fs.lstatSync(linkPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: 'missing', owned: false, mode: 'mirror', path: linkPath };
    }
    if (err && err.code === 'ENOTDIR') {
      return {
        status: 'conflict',
        owned: false,
        mode: 'mirror',
        path: linkPath,
        detail: 'parent path component is not a directory',
      };
    }
    throw err;
  }

  // Legacy symlink migration or foreign symlink detection
  if (lstat.isSymbolicLink()) {
    const rawTarget = fs.readlinkSync(linkPath);
    const resolvedLexical = canonicalPath(path.resolve(path.dirname(linkPath), rawTarget));
    let isDangling = false;
    let realTarget = resolvedLexical;
    try {
      fs.statSync(linkPath);
      realTarget = realpathSyncNative(linkPath);
    } catch {
      isDangling = true;
    }

    const targetToCheck = isDangling ? resolvedLexical : realTarget;
    if (pathsEqual(targetToCheck, expectedTarget)) {
      return {
        status: 'broken',
        owned: true,
        legacySymlink: true,
        mode: 'mirror',
        path: linkPath,
        target: rawTarget,
        detail: isDangling ? 'dangling legacy symlink to library skill' : 'legacy symlink, needs mirror',
      };
    }
    return {
      status: 'conflict',
      owned: false,
      mode: 'mirror',
      path: linkPath,
      target: rawTarget,
      detail: isDangling ? 'foreign broken symlink' : 'foreign symlink',
    };
  }

  if (!lstat.isDirectory()) {
    const kind = lstat.isFile() ? 'existing file' : 'existing non-directory entry';
    return { status: 'conflict', owned: false, mode: 'mirror', path: linkPath, detail: kind };
  }

  // Real directory: check ownership marker
  const markerRes = readMirrorMarker(linkPath);
  if (!markerRes.valid) {
    return {
      status: 'conflict',
      owned: false,
      mode: 'mirror',
      path: linkPath,
      detail: markerRes.exists ? 'invalid ownership marker' : 'existing directory',
    };
  }

  const marker = markerRes.marker;
  if (marker.skill !== skillName || !pathsEqual(canonicalPath(marker.library), expectedTarget)) {
    return {
      status: 'conflict',
      owned: false,
      mode: 'mirror',
      path: linkPath,
      detail: 'marker belongs to different skill or library',
    };
  }

  const hardlinked = isMarkerAllHardlinked(marker);

  // Inspect library skill tree if present
  const libValid = hasValidSkillInLibrary(libraryRoot, skillName);
  let libTree = null;
  if (libValid) {
    try {
      libTree = scanLibrarySkillTree(expectedTarget);
    } catch {
      libTree = null;
    }
  }

  // Precompute ancestor directories of marker.files keys
  const markerAncestors = new Set();
  for (const rel of Object.keys(marker.files)) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      markerAncestors.add(parts.slice(0, i).join('/'));
    }
  }

  // Walk mirror directory without following symlinks
  const mirrorDirs = new Set();
  const mirrorFiles = new Map(); // relPosix -> { absPath, size, mtimeMs, dev, ino, sha256, statMatchesMarker }
  const mirrorSymlinks = new Map(); // relPosix -> rawTarget
  let userModified = false;
  // Refresh marker sha256/size/mtimeMs when a hard-linked file was edited in place through the
  // library so a later rename-replace will still recognize those bytes as ours (not a user edit).
  let markerNeedsRefresh = false;
  const refreshedMarkerEntries = new Map();
  const nowMs = Date.now();
  // Avoid trusting mtime equality for files modified within the current clock tick window.
  const RACY_MTIME_WINDOW_MS = 100;

  function getLibSha(relPosix, lFile) {
    if (lFile._sha256 === undefined) {
      lFile._sha256 = sha256File(lFile.absPath);
    }
    return lFile._sha256;
  }

  function walkMirror(curDir, relPrefix) {
    const dirents = fs.readdirSync(curDir, { withFileTypes: true });
    for (const d of dirents) {
      if (!relPrefix && d.name === MIRROR_MARKER_FILENAME) {
        continue;
      }
      // `__pycache__` etc. appear when an agent runs the skill's scripts from the mirror. They are
      // not user edits, so they must not block disable/resync/remove (see isToolGeneratedEntry).
      if (isToolGeneratedEntry(d.name, d.isDirectory())) {
        continue;
      }
      const absPath = path.join(curDir, d.name);
      const relPosix = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      const lst = fs.lstatSync(absPath);

      if (lst.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(absPath);
        mirrorSymlinks.set(relPosix, rawTarget);
        const rec = marker.files[relPosix];
        if (!rec || rec.symlink === undefined || rec.symlink !== rawTarget) {
          userModified = true;
        }
        continue;
      }

      if (lst.isDirectory()) {
        mirrorDirs.add(relPosix);
        walkMirror(absPath, relPosix);
        const inLibDirs = libTree ? libTree.dirs.has(relPosix) : false;
        if (!inLibDirs && !markerAncestors.has(relPosix)) {
          userModified = true;
        }
        continue;
      }

      if (lst.isFile()) {
        const rec = marker.files[relPosix];
        const mEntry = {
          absPath,
          size: lst.size,
          mtimeMs: lst.mtimeMs,
          dev: lst.dev,
          ino: lst.ino,
          sha256: null,
          statMatchesMarker: false,
        };
        mirrorFiles.set(relPosix, mEntry);
        if (!rec || rec.symlink !== undefined) {
          userModified = true;
          continue;
        }

        const libFile = libTree ? libTree.files.get(relPosix) : null;
        const stillHardlinkedToLib =
          rec.hardlink === true &&
          libFile != null &&
          lst.ino !== 0 &&
          libFile.dev === lst.dev &&
          libFile.ino === lst.ino;

        // Cheap fast-path: skip hashing when size and mtime still match the marker and the file
        // is outside the coarse-mtime racy window.
        const statMatchesMarker =
          lst.size === rec.size &&
          typeof rec.mtimeMs === 'number' &&
          lst.mtimeMs === rec.mtimeMs &&
          Math.abs(nowMs - lst.mtimeMs) >= RACY_MTIME_WINDOW_MS;
        mEntry.statMatchesMarker = statMatchesMarker;

        if (stillHardlinkedToLib) {
          if (!statMatchesMarker) {
            const mSha = sha256File(absPath);
            mEntry.sha256 = mSha;
            if (mSha !== rec.sha256 || lst.size !== rec.size || rec.mtimeMs !== lst.mtimeMs) {
              markerNeedsRefresh = true;
              refreshedMarkerEntries.set(relPosix, {
                ...rec,
                size: lst.size,
                mtimeMs: lst.mtimeMs,
                sha256: mSha,
              });
            }
          }
          continue;
        }

        if (statMatchesMarker) {
          // Bytes still match what the marker recorded, so the mirror was not edited by the user.
          continue;
        }

        const mSha = sha256File(absPath);
        mEntry.sha256 = mSha;
        const matchesRecordedHash = lst.size === rec.size && mSha === rec.sha256;
        // A hard-linked mirror file shares its content with the library file it was linked from.
        // If that library file was edited in place (editor save, `>>`, or a save through
        // .claude/skills/<name>) the mirror's bytes change too, so the hash in the marker goes
        // stale. That was harmless while the inode still matched the library, but as soon as the
        // library copy was replaced (import/install --replace, trash restore --replace, rename
        // replace, or sync scripts) the inode no longer matched and the mirror looked "modified
        // by user" forever: it could not be resynced, disabled or removed.
        //
        // If the file still has another hard link (nlink > 1), the same bytes live on somewhere
        // else (the old library copy now in .trash/, or another workspace's mirror), so replacing
        // or deleting this mirror loses nothing. Only a file whose bytes match neither the marker
        // nor the current library and has no other hard links (nlink == 1) is protected as a user
        // edit.
        const editedButStillShared =
          rec.hardlink === true && lst.ino !== 0 && typeof lst.nlink === 'number' && lst.nlink > 1;
        const matchesCurrentLib =
          !matchesRecordedHash &&
          !editedButStillShared &&
          libFile != null &&
          lst.size === libFile.size &&
          mSha === getLibSha(relPosix, libFile);
        if (!matchesRecordedHash && !editedButStillShared && !matchesCurrentLib) {
          userModified = true;
        }
        continue;
      }

      // Unexpected special file inside mirror
      userModified = true;
    }
  }

  walkMirror(linkPath, '');

  // Best-effort refresh of stale marker hashes after observing in-place edits on hard-linked files.
  // Never rewrite markers of user-modified mirrors; ignore I/O errors so read-only workspaces work.
  if (!userModified && markerNeedsRefresh && refreshedMarkerEntries.size > 0) {
    try {
      const nextFiles = { ...marker.files };
      for (const [relPosix, nextRec] of refreshedMarkerEntries.entries()) {
        nextFiles[relPosix] = nextRec;
      }
      writeFileAtomic(
        path.join(linkPath, MIRROR_MARKER_FILENAME),
        JSON.stringify({ ...marker, files: nextFiles }, null, 2) + '\n'
      );
    } catch {
      // ignore best-effort marker refresh failure
    }
  }

  if (userModified) {
    return {
      status: 'conflict',
      owned: false,
      userModified: true,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: 'mirror modified by user',
    };
  }

  if (!libValid || !libTree) {
    return {
      status: 'broken',
      owned: true,
      userModified: false,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: 'library skill missing',
    };
  }

  // Compare mirror against current library skill tree
  let missingFiles = false;
  let outOfDate = false;

  for (const relPosix of libTree.files.keys()) {
    if (!mirrorFiles.has(relPosix)) {
      missingFiles = true;
      break;
    }
  }
  if (!missingFiles) {
    for (const relPosix of libTree.symlinks.keys()) {
      if (!mirrorSymlinks.has(relPosix)) {
        missingFiles = true;
        break;
      }
    }
  }
  if (!missingFiles) {
    for (const relPosix of libTree.dirs.keys()) {
      if (!mirrorDirs.has(relPosix)) {
        missingFiles = true;
        break;
      }
    }
  }

  // Check for stale files removed from library
  for (const relPosix of mirrorFiles.keys()) {
    if (!libTree.files.has(relPosix)) {
      outOfDate = true;
      break;
    }
  }
  if (!outOfDate) {
    for (const relPosix of mirrorSymlinks.keys()) {
      if (!libTree.symlinks.has(relPosix)) {
        outOfDate = true;
        break;
      }
    }
  }
  if (!outOfDate) {
    for (const relPosix of mirrorDirs.keys()) {
      if (!libTree.dirs.has(relPosix)) {
        outOfDate = true;
        break;
      }
    }
  }

  // Check file identity (same inode for hardlink; stat fast-path then sha256 for copy)
  if (!missingFiles && !outOfDate) {
    for (const [relPosix, lFile] of libTree.files.entries()) {
      const mFile = mirrorFiles.get(relPosix);
      const rec = marker.files[relPosix];
      if (!mFile || !rec) {
        missingFiles = true;
        break;
      }
      if (rec.hardlink === true) {
        const sameInode = mFile.ino !== 0 && mFile.dev === lFile.dev && mFile.ino === lFile.ino;
        if (!sameInode) {
          if (mFile.ino !== 0 || mFile.size !== lFile.size) {
            outOfDate = true;
            break;
          }
          const mSha = mFile.sha256 !== null ? mFile.sha256 : sha256File(mFile.absPath);
          if (mSha !== getLibSha(relPosix, lFile)) {
            outOfDate = true;
            break;
          }
        }
      } else {
        if (mFile.size !== lFile.size) {
          outOfDate = true;
          break;
        }
        const libStatUnchanged =
          mFile.statMatchesMarker &&
          typeof rec.libMtimeMs === 'number' &&
          lFile.mtimeMs === rec.libMtimeMs &&
          Math.abs(nowMs - lFile.mtimeMs) >= RACY_MTIME_WINDOW_MS;
        if (!libStatUnchanged) {
          const mSha = mFile.sha256 !== null ? mFile.sha256 : sha256File(mFile.absPath);
          if (mSha !== getLibSha(relPosix, lFile)) {
            outOfDate = true;
            break;
          }
        }
      }
    }
  }

  if (!missingFiles && !outOfDate) {
    for (const [relPosix, libLinkTarget] of libTree.symlinks.entries()) {
      if (mirrorSymlinks.get(relPosix) !== libLinkTarget) {
        outOfDate = true;
        break;
      }
    }
  }

  if (missingFiles) {
    return {
      status: 'broken',
      owned: true,
      userModified: false,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: 'mirror missing files',
    };
  }

  if (outOfDate) {
    return {
      status: 'broken',
      owned: true,
      userModified: false,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: 'mirror out of date',
    };
  }

  return {
    status: 'linked',
    owned: true,
    userModified: false,
    mode: 'mirror',
    hardlinked,
    path: linkPath,
    target: expectedTarget,
  };
}

/**
 * True when an inspection result represents an owned, unmodified mirror that is lagging behind
 * the library (out-of-date files or missing newly-added files) and can be rebuilt safely.
 */
export function isStaleMirrorInfo(info) {
  return Boolean(
    info &&
      info.mode === 'mirror' &&
      info.status === 'broken' &&
      info.owned === true &&
      !info.userModified &&
      !info.legacySymlink &&
      (info.detail === 'mirror out of date' || info.detail === 'mirror missing files')
  );
}

/**
 * Inspect a single target entry for a given skill name.
 * `targetOrDir` may be a TARGETS entry or its `dir` string.
 */
/**
 * When two target folders are the same physical folder (for example `.agents/skills` is a
 * symlink to `.claude/skills`, a common way to share skills between Codex and Claude), only one
 * of them may manage entries. Otherwise enabling for Claude alone created `.claude/skills/<name>`
 * and the next step, "remove it from `.agents/skills` because Codex is not selected", deleted the
 * very same entry while reporting success (v1.0.0 review A#3).
 *
 * Returns the primary target folder that `dir` is an alias of, or null. In a group of folders
 * that resolve to the same real path, the primary is the one that is a real directory (not a
 * symlink); if every member is a symlink, the first one in TARGETS order. `baseDir` is the
 * workspace, or the home folder for the global targets (they use the same relative folders).
 */
export function findTargetDirAlias(baseDir, dir) {
  const real = realpathOrNull(path.join(baseDir, dir));
  if (real === null) return null;
  const group = [];
  for (const t of TARGETS) {
    if (group.some((g) => g.dir === t.dir)) continue;
    const otherReal = t.dir === dir ? real : realpathOrNull(path.join(baseDir, t.dir));
    if (otherReal !== null && pathsEqual(otherReal, real)) {
      group.push({ dir: t.dir, isSymlink: isSymlinkPath(path.join(baseDir, t.dir)) });
    }
  }
  if (group.length < 2) return null;
  const primary = group.find((g) => !g.isSymlink) || group[0];
  return primary.dir === dir ? null : primary.dir;
}

export function realpathOrNull(p) {
  try {
    return canonicalPath(fs.realpathSync(p));
  } catch {
    return null;
  }
}

function isSymlinkPath(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function inspectLink(workspace, libraryRoot, targetOrDir, skillName) {
  const target = typeof targetOrDir === 'string' ? getTargetByDir(targetOrDir) : targetOrDir;
  const mode = target ? target.mode : 'symlink';
  const dir = target ? target.dir : targetOrDir;
  // An aliased folder reports what its primary folder holds, and is never owned, so no command
  // creates, migrates or removes anything through it (see findTargetDirAlias).
  const primaryDir = findTargetDirAlias(workspace, dir);
  if (primaryDir !== null) {
    const primaryInfo = inspectLink(workspace, libraryRoot, primaryDir, skillName);
    return {
      status: primaryInfo.status === 'linked' ? 'linked' : primaryInfo.status === 'missing' ? 'missing' : 'conflict',
      owned: false,
      alias: true,
      mode,
      path: path.join(workspace, dir, skillName),
      target: primaryInfo.target,
      detail: `shared folder: ${dir} is the same folder as ${primaryDir}`,
    };
  }
  if (mode === 'mirror') {
    return inspectMirrorLink(workspace, libraryRoot, dir, skillName);
  }
  return inspectSymlinkLink(workspace, libraryRoot, dir, skillName);
}

/**
 * Determine whether an arbitrary symlink at `entryPath` points inside `<lib>/skills/`.
 */
function isSymlinkIntoLibrary(entryPath, libraryRoot) {
  let lstat;
  try {
    lstat = fs.lstatSync(entryPath);
  } catch {
    return { isLibraryLink: false };
  }
  if (!lstat.isSymbolicLink()) {
    return { isLibraryLink: false };
  }
  const rawTarget = fs.readlinkSync(entryPath);
  const libSkillsDir = canonicalPath(getLibrarySkillsDir(libraryRoot));
  const resolvedLexical = canonicalPath(path.resolve(path.dirname(entryPath), rawTarget));

  let broken = false;
  let realTarget = resolvedLexical;
  try {
    fs.statSync(entryPath);
    realTarget = realpathSyncNative(entryPath);
  } catch {
    broken = true;
  }

  const targetToCheck = broken ? resolvedLexical : realTarget;
  if (isPathInside(libSkillsDir, targetToCheck) && !pathsEqual(libSkillsDir, targetToCheck)) {
    return { isLibraryLink: true, broken, target: rawTarget, resolvedTarget: targetToCheck };
  }
  return { isLibraryLink: false, broken, target: rawTarget };
}

/**
 * Determine whether an arbitrary entry in a target folder is managed by orca-skill
 * for the given libraryRoot (either a symlink into `<lib>/skills/` or a mirror
 * directory carrying our ownership marker pointing into `<lib>/skills/`).
 */
export function inspectManagedTargetEntry(workspace, libraryRoot, target, entryName) {
  const entryPath = path.join(workspace, target.dir, entryName);
  // Entries seen through an aliased folder belong to its primary folder; never touch them here.
  if (findTargetDirAlias(workspace, target.dir) !== null) {
    return { managed: false, path: entryPath, alias: true };
  }
  const symCheck = isSymlinkIntoLibrary(entryPath, libraryRoot);
  if (symCheck.isLibraryLink) {
    return {
      managed: true,
      isMirror: false,
      legacySymlink: target.mode === 'mirror',
      broken: symCheck.broken || target.mode === 'mirror',
      userModified: false,
      mode: target.mode,
      path: entryPath,
    };
  }

  if (target.mode !== 'mirror') {
    return { managed: false };
  }

  let lst;
  try {
    lst = fs.lstatSync(entryPath);
  } catch {
    return { managed: false };
  }
  if (!lst.isDirectory() || lst.isSymbolicLink()) {
    return { managed: false };
  }

  const markerRes = readMirrorMarker(entryPath);
  if (!markerRes.valid) {
    return { managed: false };
  }

  const libSkillsDir = canonicalPath(getLibrarySkillsDir(libraryRoot));
  const markerLibCanonical = canonicalPath(markerRes.marker.library);
  if (
    markerRes.marker.skill !== entryName ||
    !isPathInside(libSkillsDir, markerLibCanonical) ||
    pathsEqual(libSkillsDir, markerLibCanonical)
  ) {
    return { managed: false };
  }

  // Run full mirror inspection under marker's skill name to check user modifications / broken state
  const info = inspectMirrorLink(workspace, libraryRoot, target.dir, entryName);
  return {
    managed: true,
    isMirror: true,
    legacySymlink: false,
    broken: info.status === 'broken',
    userModified: Boolean(info.userModified),
    hardlinked: info.hardlinked,
    detail: info.detail,
    mode: 'mirror',
    path: entryPath,
  };
}

export function inspectGlobalLink(homeDir, libraryRoot, gTarget, skillName) {
  if (gTarget.mode === 'mirror') {
    return inspectMirrorLink(homeDir, libraryRoot, gTarget.relDir, skillName);
  }
  return inspectSymlinkLink(homeDir, libraryRoot, gTarget.relDir, skillName);
}

/**
 * Safely remove an entry previously verified as owned & unmodified.
 */
export function removeManagedEntry(entryPath, { isMirror, legacySymlink }) {
  const lst = fs.lstatSync(entryPath);
  if (isMirror && !legacySymlink) {
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new Error('mirror target changed to non-directory');
    }
    safeRemoveDirectory(entryPath);
  } else {
    if (!lst.isSymbolicLink()) {
      throw new Error('target changed to non-symlink');
    }
    unlinkSyncSafe(entryPath);
  }
}
