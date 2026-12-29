import fs from 'node:fs';
import path from 'node:path';
import { ALL_GLOBAL_TARGETS, MIRROR_MARKER_FILENAME, SKILL_FILENAME, TARGETS } from './constants.mjs';
import {
  canonicalPath,
  dirsForAgents,
  knownMissing,
  normalizeAgents,
  pathsEqual,
  realpathSyncNative,
  isGitMetadataEntry,
  unlinkSyncSafe,
} from './fs-utils.mjs';
import { getExpectedSkillDir, getLibrarySkillsDir, getTrashRoot, hasValidSkillInLibrary } from './library.mjs';
import { getTargetByDir, sha256File } from './registry.mjs';
import {
  isToolGeneratedEntry,
  readMirrorMarker,
  removeMirrorDirectory,
  scanLibrarySkillTree,
} from './mirror.mjs';
import { isPathInside } from './commands/import.mjs';

// ---------------------------------------------------------------------------
// Symlink & Mirror inspection / ownership checks
// ---------------------------------------------------------------------------

/** Detail of a mirror made by an older version whose files are still the library's own files. */
const MIRROR_SHARED_DETAIL = 'mirror shares files with the library';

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

/**
 * Whether two paths are hard links to one file.
 *
 * Needs BigInt stats: NTFS file ids use all 64 bits (the high 16 are a reuse counter), and the
 * default Number form rounds anything above 2^53, so different files can report the same `ino`.
 * Callers still have to compare the contents before they give up one of the two: some file systems
 * have wider ids than 64 bits or invent them.
 */
function isSameFile(a, b) {
  try {
    const x = fs.lstatSync(a, { bigint: true });
    const y = fs.lstatSync(b, { bigint: true });
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
}

/**
 * Whether this very file, with these very bytes, is also part of a trashed copy of the skill. Only
 * used for hard-linked mirrors made by older versions, see inspectMirrorLink.
 */
function isFileKeptInTrash(libraryRoot, skillName, relPosix, absPath, lst, sha256) {
  if (!(lst.nlink > 1)) return false;
  const trashRoot = getTrashRoot(libraryRoot);
  let ids;
  try {
    ids = fs.readdirSync(trashRoot);
  } catch {
    return false;
  }
  // Trash ids start with the skill name, cut short for very long names (buildTrashEntryId).
  const prefix = skillName.slice(0, 180);
  for (const id of ids) {
    if (!id.startsWith(prefix)) continue;
    try {
      const kept = path.join(trashRoot, id, ...relPosix.split('/'));
      if (isSameFile(kept, absPath) && sha256File(kept) === sha256) return true;
    } catch {
      // not in this trashed copy
    }
  }
  return false;
}

const POSSIBLE_LEFTOVER_DETAIL =
  'existing directory without our marker, but everything in it is identical to the library version: ' +
  'probably left over when an older version could not finish removing it. If you do not need it, delete this folder yourself and try again';

/**
 * Whether an unmarked folder holds nothing but (some of) the library's own files. Versions up to
 * v1.2.1 left such folders behind when a file was open: they deleted the marker first. A copy the
 * user made or kept on purpose can look exactly the same, so this only improves the message; the
 * folder is never removed on this evidence.
 */
function isIdenticalToLibrary(dirPath, libraryRoot, skillName) {
  if (!hasValidSkillInLibrary(libraryRoot, skillName)) return false;
  const same = (dir, prefix, tree) =>
    fs.readdirSync(dir, { withFileTypes: true }).every((d) => {
      if (isToolGeneratedEntry(d.name, d.isDirectory())) return true;
      const abs = path.join(dir, d.name);
      const rel = prefix + d.name;
      if (d.isSymbolicLink()) return tree.symlinks.get(rel) === fs.readlinkSync(abs);
      if (d.isDirectory()) return tree.dirs.has(rel) && same(abs, `${rel}/`, tree);
      const lib = tree.files.get(rel);
      return lib !== undefined && fs.lstatSync(abs).size === lib.size && sha256File(abs) === sha256File(lib.absPath);
    });
  try {
    return same(dirPath, '', scanLibrarySkillTree(getExpectedSkillDir(libraryRoot, skillName)));
  } catch {
    return false;
  }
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
        // In a folder shared with another target a symlink into the library is only ours when the
        // record says that folder is in use; callers that clean up unrecorded folders check this.
        sharedFolder: isSharedFolder(workspace, targetDir),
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
  if (!markerRes.exists && isIdenticalToLibrary(linkPath, libraryRoot, skillName)) {
    return {
      status: 'conflict',
      owned: false,
      possibleLeftover: true,
      mode: 'mirror',
      path: linkPath,
      detail: POSSIBLE_LEFTOVER_DETAIL,
    };
  }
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

  // True while any file is still the library's own file: a mirror made by an older version.
  let hardlinked = false;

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
  // Older versions also mirrored a repository's `.git`. Its empty folders (refs/tags, ...) are in
  // neither the marker nor the library tree, but they are ours when that `.git` is in the marker.
  const isInsideMirroredGitDir = (rel) => {
    const parts = rel.split('/');
    const i = parts.findIndex((p) => isGitMetadataEntry(p));
    return i >= 0 && markerAncestors.has(parts.slice(0, i + 1).join('/'));
  };

  // Walk mirror directory without following symlinks
  const mirrorDirs = new Set();
  const mirrorFiles = new Map(); // relPosix -> { absPath, size, mtimeMs, sha256, statMatchesMarker }
  const mirrorSymlinks = new Map(); // relPosix -> rawTarget
  let userModified = false;
  // Set when a file is fine to replace but the marker no longer describes it: rebuild the mirror,
  // or the next library update would mistake that file for a user edit.
  let markerOutdated = false;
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
        if (!inLibDirs && !markerAncestors.has(relPosix) && !isInsideMirroredGitDir(relPosix)) {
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
          sha256: null,
          statMatchesMarker: false,
        };
        mirrorFiles.set(relPosix, mEntry);
        if (!rec || rec.symlink !== undefined) {
          userModified = true;
          continue;
        }

        const libFile = libTree ? libTree.files.get(relPosix) : null;
        // Mirrors made by older versions are hard links. A file that is still the library's own loses
        // nothing when a copy replaces it. The contents are compared as well, so that a wrong file id
        // can never pass an edit off as the library's file; if they differ, the checks below decide.
        // Copies (`hardlink: false`) skip all of this.
        if (
          rec.hardlink === true &&
          libFile != null &&
          lst.nlink > 1 &&
          lst.size === libFile.size &&
          isSameFile(absPath, libFile.absPath)
        ) {
          mEntry.sha256 = sha256File(absPath);
          if (mEntry.sha256 === getLibSha(relPosix, libFile)) {
            hardlinked = true;
            continue;
          }
        }

        // Cheap fast-path: skip hashing when size and mtime still match the marker and the file
        // is outside the coarse-mtime racy window.
        const statMatchesMarker =
          lst.size === rec.size &&
          typeof rec.mtimeMs === 'number' &&
          lst.mtimeMs === rec.mtimeMs &&
          Math.abs(nowMs - lst.mtimeMs) >= RACY_MTIME_WINDOW_MS;
        mEntry.statMatchesMarker = statMatchesMarker;
        if (statMatchesMarker) {
          // Bytes still match what the marker recorded, so the mirror was not edited by the user.
          continue;
        }

        const mSha = mEntry.sha256 ?? sha256File(absPath);
        mEntry.sha256 = mSha;
        if (lst.size === rec.size && mSha === rec.sha256) continue;

        // The bytes are not the recorded ones. Replacing the file is safe only if they exist
        // elsewhere: in the current library, or (old hard links only) in a trashed copy of this
        // skill, which is where `--replace` moves the previous library version after it had been
        // edited in place. "Has another hard link" alone proves nothing: that other link may be
        // the mirror of another workspace, and migrating both would lose the last copy.
        const matchesCurrentLib =
          libFile != null && lst.size === libFile.size && mSha === getLibSha(relPosix, libFile);
        if (matchesCurrentLib || (rec.hardlink === true && isFileKeptInTrash(libraryRoot, skillName, relPosix, absPath, lst, mSha))) {
          markerOutdated = true;
        } else {
          userModified = true;
        }
        continue;
      }

      // Unexpected special file inside mirror
      userModified = true;
    }
  }

  walkMirror(linkPath, '');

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
  let outOfDate = markerOutdated;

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

  // Check file content (stat fast-path, then sha256)
  if (!missingFiles && !outOfDate) {
    for (const [relPosix, lFile] of libTree.files.entries()) {
      const mFile = mirrorFiles.get(relPosix);
      const rec = marker.files[relPosix];
      if (!mFile || !rec) {
        missingFiles = true;
        break;
      }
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

  if (!missingFiles && !outOfDate) {
    for (const [relPosix, libLinkTarget] of libTree.symlinks.entries()) {
      if (mirrorSymlinks.get(relPosix) !== libLinkTarget) {
        outOfDate = true;
        break;
      }
    }
  }

  if (hardlinked) {
    return {
      status: 'broken',
      owned: true,
      userModified: false,
      mode: 'mirror',
      hardlinked,
      path: linkPath,
      target: expectedTarget,
      detail: MIRROR_SHARED_DETAIL,
    };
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
 * the library (out-of-date files or missing newly-added files), or still hard-linked to it by an
 * older version, and can be rebuilt safely. A 1.3.0 symlink in a folder shared with a mirror folder
 * counts as well: it has to become a mirror, and the panel does that on its own.
 */
export function isStaleMirrorInfo(info) {
  return Boolean(
    info &&
      info.mode === 'mirror' &&
      info.status === 'broken' &&
      info.owned === true &&
      !info.userModified &&
      (info.legacySymlink
        ? // A recorded 1.3.0 symlink in a shared folder is migrated with the stale mirrors. Callers
          // only ask about recorded entries, so a hand-made link is never migrated by this.
          info.sharedFolder === true && info.detail === 'legacy symlink, needs mirror'
        : info.detail === 'mirror out of date' ||
          info.detail === 'mirror missing files' ||
          info.detail === MIRROR_SHARED_DETAIL)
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

/**
 * Identifies the entry `<baseDir>/<dir>/<name>` by the real folder it is in, so that folders which
 * are one physical folder (see effectiveTargetMode) give the same key for the same entry. Commands
 * that visit every target use it to deal with such an entry once.
 */
export function entryPhysicalKey(baseDir, dir, name) {
  const real = realpathOrNull(path.join(baseDir, dir)) ?? canonicalPath(path.join(baseDir, dir));
  return path.join(real, name);
}

/**
 * Whether the entry `name` in global folder `gTarget` is one that the global targets `wanted` ask
 * for: either `gTarget` is one of them, or one of them is the same physical folder (see
 * effectiveTargetMode). Without the second half, a skill that is global for `~/.agents/skills` only
 * was removed again through `~/.claude/skills` when that folder is a link to the same folder
 * (the global form of v1.0.0 review A#3).
 */
export function isGlobalEntryWanted(homeDir, gTarget, name, wanted) {
  if (wanted.includes(gTarget)) return true;
  const key = entryPhysicalKey(homeDir, gTarget.relDir, name);
  return wanted.some((t) => entryPhysicalKey(homeDir, t.relDir, name) === key);
}

/** The entry `p` by the real folder it is in: two folders that are one folder give the same path. */
export function physicalEntryPath(p) {
  const real = realpathOrNull(path.dirname(p)) ?? canonicalPath(path.dirname(p));
  return path.join(real, path.basename(p));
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

/**
 * Relative folders whose entries are mirrors by design (project and user-level tables agree on the
 * mode of a folder). Worked out on first use; the tables are fixed at start-up.
 */
let mirrorDirsCache = null;
function mirrorDirs() {
  if (mirrorDirsCache === null) {
    const dirs = new Set();
    for (const t of TARGETS) if (t.mode === 'mirror') dirs.add(t.dir);
    for (const t of ALL_GLOBAL_TARGETS) if (t.mode === 'mirror') dirs.add(t.relDir);
    mirrorDirsCache = [...dirs];
  }
  return mirrorDirsCache;
}

/**
 * The mode really used for the entries of folder `dir` under `baseDir` (the workspace, or the home
 * folder for the global targets).
 *
 * Normally the target's own `mode`. But when the folder is the same physical folder as a mirror
 * folder (Orca's bot folders: `.claude/skills` and `.agents/skills` are both symlinks to
 * `<bot>/skills`), its entries are mirrors too. Antigravity reads that physical folder through the
 * `.agents/skills` link and does not recognise a skill whose own folder is a symlink to the
 * library, while a real skill folder behind a symlinked parent is fine. Without this the shared
 * folder got symlinks (created for `.claude/skills`, the primary one) and Antigravity saw nothing.
 *
 * An entry that is already a symlink to the library then counts as an old (legacy) symlink that
 * needs a mirror, which is the migration the mirror targets always had.
 */
export function effectiveTargetMode(baseDir, dir, ownMode) {
  if (ownMode === 'mirror') return 'mirror';
  const real = realpathOrNull(path.join(baseDir, dir));
  if (real === null) return ownMode;
  for (const other of mirrorDirs()) {
    if (other === dir) continue;
    const otherReal = realpathOrNull(path.join(baseDir, other));
    if (otherReal !== null && pathsEqual(otherReal, real)) return 'mirror';
  }
  return ownMode;
}

/**
 * Whether folder `dir` under `baseDir` is the same physical folder as another folder we manage
 * (project or user-level target). Entries in such a folder are looked at with extra care: a
 * symlink into the library there may have been made by hand (see `sharedFolder` below).
 */
export function isSharedFolder(baseDir, dir) {
  const real = realpathOrNull(path.join(baseDir, dir));
  if (real === null) return false;
  const others = new Set([...TARGETS.map((t) => t.dir), ...ALL_GLOBAL_TARGETS.map((t) => t.relDir)]);
  for (const other of others) {
    if (other === dir) continue;
    const otherReal = realpathOrNull(path.join(baseDir, other));
    if (otherReal !== null && pathsEqual(otherReal, real)) return true;
  }
  return false;
}

/**
 * The target folders an agent set uses in `baseDir`: `dirsForAgents`, plus the primary folder of
 * each one that is an alias of another folder (the entry lives there, see findTargetDirAlias).
 */
export function dirsForAgentsIn(baseDir, agents) {
  const dirs = new Set(dirsForAgents(agents));
  // Antigravity reads `.agents/skills` as well as `.agent/skills`. When `.agents/skills` is one
  // folder with a folder this set already uses (an Orca Bot), the skill is there already, and a
  // copy in `.agent/skills` would make Antigravity load it twice.
  if (dirs.has('.agent/skills')) {
    const read = realpathOrNull(path.join(baseDir, '.agents/skills'));
    const covered = read !== null && [...dirs].some((dir) => {
      if (dir === '.agent/skills') return false;
      const other = realpathOrNull(path.join(baseDir, dir));
      return other !== null && pathsEqual(other, read);
    });
    if (covered) dirs.delete('.agent/skills');
  }
  for (const dir of [...dirs]) {
    const primaryDir = findTargetDirAlias(baseDir, dir);
    if (primaryDir !== null) dirs.add(primaryDir);
  }
  return dirs;
}

export function inspectLink(workspace, libraryRoot, targetOrDir, skillName) {
  const target = typeof targetOrDir === 'string' ? getTargetByDir(targetOrDir) : targetOrDir;
  const dir = target ? target.dir : targetOrDir;
  // A folder shared with a mirror folder holds mirrors (see effectiveTargetMode).
  const mode = target ? effectiveTargetMode(workspace, dir, target.mode) : 'symlink';
  // An aliased folder reports what its primary folder holds, and is never owned, so no command
  // creates, migrates or removes anything through it (see findTargetDirAlias).
  const primaryDir = findTargetDirAlias(workspace, dir);
  if (primaryDir !== null) {
    const primaryInfo = inspectLink(workspace, libraryRoot, primaryDir, skillName);
    // What the folder really holds, as the primary folder reports it: the state, why, and whether
    // the copy was edited. `aliasOf` says which folder it is, so that callers (and the panel) do
    // not count the same entry twice. It is never owned: nothing is changed through it.
    return {
      status: primaryInfo.status,
      owned: false,
      alias: true,
      aliasOf: primaryDir,
      ...(primaryInfo.userModified ? { userModified: true } : {}),
      ...(primaryInfo.possibleLeftover ? { possibleLeftover: true } : {}),
      mode,
      path: path.join(workspace, dir, skillName),
      target: primaryInfo.target,
      detail: primaryInfo.detail ?? `shared folder: ${dir} is the same folder as ${primaryDir}`,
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
  const mode = effectiveTargetMode(workspace, target.dir, target.mode);
  const symCheck = isSymlinkIntoLibrary(entryPath, libraryRoot);
  if (symCheck.isLibraryLink) {
    return {
      managed: true,
      isMirror: false,
      legacySymlink: mode === 'mirror',
      // A mirror folder that is shared with another target folder (see effectiveTargetMode): a
      // symlink into the library there may be one the user made by hand, so a scan of unrecorded
      // entries (doctor, the clean-up of global folders) must not treat it as ours. Entries that
      // are recorded are migrated through inspectLink, which does not need this flag.
      sharedFolderSymlink: mode === 'mirror' && isSharedFolder(workspace, target.dir),
      broken: symCheck.broken || mode === 'mirror',
      userModified: false,
      mode,
      path: entryPath,
    };
  }

  if (mode !== 'mirror') {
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
  // Folders that are one physical folder with a mirror folder hold mirrors (see effectiveTargetMode).
  if (effectiveTargetMode(homeDir, gTarget.relDir, gTarget.mode) === 'mirror') {
    return inspectMirrorLink(homeDir, libraryRoot, gTarget.relDir, skillName);
  }
  return inspectSymlinkLink(homeDir, libraryRoot, gTarget.relDir, skillName);
}

/** Folders `agents` would use in an ordinary project but not here, see dirsForAgentsIn. */
export function redundantDirsFor(baseDir, agents) {
  const used = dirsForAgentsIn(baseDir, agents);
  return dirsForAgents(agents).filter((dir) => !used.has(dir));
}

/**
 * Second copies (made before 1.3.4) that may be deleted: our own, unedited, and only while the
 * skill really is in the folder the agent reads instead.
 */
export function redundantCopies(workspace, libraryRoot, skillName, agents) {
  return redundantDirsFor(workspace, agents).flatMap((dir) => {
    const info = inspectLink(workspace, libraryRoot, dir, skillName);
    if (info.alias || !info.owned || info.userModified) return [];
    const { status } = inspectLink(workspace, libraryRoot, '.agents/skills', skillName);
    return status === 'linked' || status === 'broken' ? [{ dir, info }] : [];
  });
}

/**
 * Whether the disk gives agent `id` the skill: its folder holds our entry, or a copy of ours the
 * user edited. A failed write, or a stranger's folder of the same name, does not count.
 */
export function agentHasSkill(workspace, libraryRoot, skillName, id) {
  // Antigravity reads either of its two folders.
  const dirs = id === 'antigravity' ? ['.agent/skills', '.agents/skills'] : dirsForAgents([id]);
  return dirs.some((dir) => {
    let info = inspectLink(workspace, libraryRoot, dir, skillName);
    if (info.alias) info = inspectLink(workspace, libraryRoot, info.aliasOf, skillName);
    return Boolean(info.owned || info.userModified);
  });
}

/**
 * Those of `agents` whose folder still holds an entry of ours. After a removal that only partly
 * worked (a file was open), this is what the project record must say, so that it matches the disk
 * and the same command can simply be run again.
 */
export function agentsStillLinked(workspace, libraryRoot, skillName, agents) {
  return normalizeAgents(agents.filter((id) => agentHasSkill(workspace, libraryRoot, skillName, id)));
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
    removeMirrorDirectory(entryPath);
  } else {
    if (!lst.isSymbolicLink()) {
      throw new Error('target changed to non-symlink');
    }
    unlinkSyncSafe(entryPath);
  }
}
