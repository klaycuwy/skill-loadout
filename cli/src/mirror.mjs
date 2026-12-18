import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { IS_WINDOWS, MIRROR_MARKER_FILENAME, MIRROR_MARKER_VERSION } from './constants.mjs';
import {
  canonicalPath,
  cmpAscii,
  getLibTreeCache,
  renameSyncSafe,
  rmdirSyncSafe,
  toPosixPath,
  unlinkSyncSafe,
  writeFileAtomic,
} from './fs-utils.mjs';
import { sha256File, sha256String } from './registry.mjs';
import { isPathInside } from './commands/import.mjs';

// ---------------------------------------------------------------------------
// Mirror directory helpers (hardlink/copy, ownership marker, safe swap/remove)
// ---------------------------------------------------------------------------

/**
 * Recursively remove a real directory without ever following symlinks out of it.
 */
export function safeRemoveDirectory(dirPath) {
  const rootStat = fs.lstatSync(dirPath);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Refusing safeRemoveDirectory on non-directory: ${dirPath}`);
  }

  function walkRemove(curDir) {
    const entries = fs.readdirSync(curDir, { withFileTypes: true });
    for (const d of entries) {
      const childPath = path.join(curDir, d.name);
      const lst = fs.lstatSync(childPath);
      if (lst.isSymbolicLink()) {
        unlinkSyncSafe(childPath);
      } else if (lst.isDirectory()) {
        walkRemove(childPath);
        rmdirSyncSafe(childPath);
      } else {
        unlinkSyncSafe(childPath);
      }
    }
  }

  walkRemove(dirPath);
  rmdirSyncSafe(dirPath);
}

/**
 * Hard-link srcFile to dstFile; fall back to copy on EXDEV/EPERM/etc.
 * Supports ORCA_SKILL_TEST_FORCE_EXDEV=1 for deterministic EXDEV fallback testing.
 */
function hardlinkOrCopy(srcFile, dstFile, mode) {
  try {
    if (process.env.ORCA_SKILL_TEST_FORCE_EXDEV === '1') {
      const simErr = new Error('EXDEV: cross-device link not permitted (simulated)');
      simErr.code = 'EXDEV';
      throw simErr;
    }
    fs.linkSync(srcFile, dstFile);
    return { hardlink: true };
  } catch (err) {
    if (
      err &&
      (err.code === 'EXDEV' ||
        err.code === 'EPERM' ||
        err.code === 'EACCES' ||
        err.code === 'ENOTSUP' ||
        err.code === 'EOPNOTSUPP' ||
        err.code === 'EMLINK' ||
        err.code === 'EROFS')
    ) {
      fs.copyFileSync(srcFile, dstFile);
      try {
        fs.chmodSync(dstFile, mode);
      } catch {
        // ignore chmod failures
      }
      return { hardlink: false };
    }
    throw err;
  }
}

/**
 * Files and folders that tools create by themselves inside a skill when they *run* it, never as
 * part of what the skill ships: Python byte-code caches and OS folder metadata.
 *
 * Why this matters: in mirror mode (.agents/skills everywhere, and every target on Windows) a
 * mirror holds real files, so running `python3 .agents/skills/foo/run.py` once drops a
 * `__pycache__/` there. Without this list that folder counted as "mirror modified by user" and the
 * skill could then never be disabled, resynced or removed. These entries are neither mirrored from
 * the library nor counted when a mirror is checked; removing a mirror still deletes them because
 * safeRemoveDirectory() deletes the whole folder. scripts/sync-*.mjs skip the same names.
 */
export function isToolGeneratedEntry(name, isDirectory) {
  if (isDirectory) return name === '__pycache__';
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.pyc') ||
    lower.endsWith('.pyo') ||
    lower === '.ds_store' ||
    lower === 'thumbs.db' ||
    lower === 'desktop.ini'
  );
}

/**
 * Scan a library skill directory for mirror creation or verification.
 * Returns { libReal, dirs: Map<relPosix, mode>, files: Map<relPosix, { absPath, size, mtimeMs, mode, dev, ino }>, symlinks: Map<relPosix, linkTarget> }.
 */
export function scanLibrarySkillTree(libSkillDir) {
  const libReal = fs.realpathSync(libSkillDir);
  // Reuse the scanned library tree across workspaces/targets during read-only commands (list).
  const cache = getLibTreeCache();
  if (cache && cache.has(libReal)) {
    return cache.get(libReal);
  }
  const dirs = new Map();
  const files = new Map();
  const symlinks = new Map();

  function walk(curDir, relPrefix) {
    const dirents = fs.readdirSync(curDir, { withFileTypes: true });
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      if (!relPrefix && d.name === MIRROR_MARKER_FILENAME) {
        continue;
      }
      // Caches created by running the skill are never copied into mirrors (see isToolGeneratedEntry).
      if (isToolGeneratedEntry(d.name, d.isDirectory())) {
        continue;
      }
      const absPath = path.join(curDir, d.name);
      const relPosix = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      const lst = fs.lstatSync(absPath);

      if (lst.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(absPath);
        const lexicalTarget = canonicalPath(path.resolve(path.dirname(absPath), rawTarget));
        if (!isPathInside(libReal, lexicalTarget)) {
          throw new Error(`Library skill symlink "${relPosix}" escapes skill directory (${rawTarget})`);
        }
        let linkTarget = rawTarget;
        try {
          const realTarget = fs.realpathSync(absPath);
          if (!isPathInside(libReal, realTarget)) {
            throw new Error(`Library skill symlink "${relPosix}" resolves outside skill directory (${rawTarget})`);
          }
          if (path.isAbsolute(rawTarget)) {
            linkTarget = toPosixPath(path.relative(path.dirname(absPath), realTarget));
          }
        } catch (err) {
          if (err && err.message && err.message.includes('resolves outside')) {
            throw err;
          }
          if (path.isAbsolute(rawTarget)) {
            linkTarget = toPosixPath(path.relative(path.dirname(absPath), lexicalTarget));
          }
        }
        symlinks.set(relPosix, linkTarget);
        continue;
      }

      if (lst.isDirectory()) {
        dirs.set(relPosix, lst.mode & 0o777);
        walk(absPath, relPosix);
        continue;
      }

      if (lst.isFile()) {
        files.set(relPosix, {
          absPath,
          size: lst.size,
          mtimeMs: lst.mtimeMs,
          mode: lst.mode & 0o777,
          dev: lst.dev,
          ino: lst.ino,
        });
      }
    }
  }

  walk(libReal, '');
  const tree = { libReal, dirs, files, symlinks };
  if (cache) cache.set(libReal, tree);
  return tree;
}

export function readMirrorMarker(mirrorDir) {
  const markerPath = path.join(mirrorDir, MIRROR_MARKER_FILENAME);
  let lst;
  try {
    lst = fs.lstatSync(markerPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, valid: false };
    }
    return { exists: true, valid: false };
  }
  if (!lst.isFile() || lst.isSymbolicLink()) {
    return { exists: true, valid: false };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch {
    return { exists: true, valid: false };
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    parsed.managedBy !== 'orca-skill' ||
    parsed.version !== MIRROR_MARKER_VERSION ||
    typeof parsed.skill !== 'string' ||
    typeof parsed.library !== 'string' ||
    !parsed.files ||
    typeof parsed.files !== 'object' ||
    Array.isArray(parsed.files)
  ) {
    return { exists: true, valid: false };
  }
  return { exists: true, valid: true, marker: parsed };
}

export function isMarkerAllHardlinked(marker) {
  for (const entry of Object.values(marker.files)) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.symlink !== undefined) continue;
    if (entry.hardlink !== true) return false;
  }
  return true;
}

/**
 * Build a fresh mirror in a hidden temp sibling dir inside targetDirAbs, then
 * atomically swap it into `<targetDirAbs>/<skillName>` and safely remove any old entry.
 */
export function buildAndInstallMirror(targetDirAbs, skillName, libSkillDir) {
  fs.mkdirSync(targetDirAbs, { recursive: true });
  const destPath = path.join(targetDirAbs, skillName);
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpNew = path.join(targetDirAbs, `.${skillName}.orca-skill-tmp-${rand}`);
  const tmpOld = path.join(targetDirAbs, `.${skillName}.orca-skill-old-${rand}`);

  const tree = scanLibrarySkillTree(libSkillDir);
  const markerFiles = {};
  let allRegularHardlinked = true;

  try {
    fs.mkdirSync(tmpNew, { recursive: true });

    // Create subdirectories first (sorted ensures parents before children)
    for (const [relPosix, mode] of tree.dirs.entries()) {
      const dstDir = path.join(tmpNew, ...relPosix.split('/'));
      fs.mkdirSync(dstDir, { recursive: true, mode });
    }

    // Hardlink (or copy on EXDEV/EPERM) regular files
    const sortedFileKeys = Array.from(tree.files.keys()).sort(cmpAscii);
    for (const relPosix of sortedFileKeys) {
      const meta = tree.files.get(relPosix);
      const dstFile = path.join(tmpNew, ...relPosix.split('/'));
      fs.mkdirSync(path.dirname(dstFile), { recursive: true });
      const { hardlink } = hardlinkOrCopy(meta.absPath, dstFile, meta.mode);
      if (!hardlink) allRegularHardlinked = false;
      // Record mtimeMs so read-only checks (list) can skip hashing unchanged files.
      // For copies, dstFile gets its own mtime while libMtimeMs tracks the source library file.
      const mirrorMtimeMs = hardlink ? meta.mtimeMs : fs.lstatSync(dstFile).mtimeMs;
      markerFiles[relPosix] = {
        size: meta.size,
        mtimeMs: mirrorMtimeMs,
        ...(hardlink ? {} : { libMtimeMs: meta.mtimeMs }),
        sha256: sha256File(meta.absPath),
        hardlink,
      };
    }

    // Reproduce internal relative symlinks (on Windows without symlink privilege, fall back cleanly)
    const sortedSymlinkKeys = Array.from(tree.symlinks.keys()).sort(cmpAscii);
    for (const relPosix of sortedSymlinkKeys) {
      const linkTarget = tree.symlinks.get(relPosix);
      const dstLink = path.join(tmpNew, ...relPosix.split('/'));
      fs.mkdirSync(path.dirname(dstLink), { recursive: true });
      try {
        fs.symlinkSync(linkTarget, dstLink);
        markerFiles[relPosix] = {
          size: Buffer.byteLength(linkTarget, 'utf8'),
          sha256: sha256String(linkTarget),
          hardlink: false,
          symlink: linkTarget,
        };
      } catch (symErr) {
        if (!IS_WINDOWS || !symErr || (symErr.code !== 'EPERM' && symErr.code !== 'EACCES')) {
          throw symErr;
        }
        const srcLinkPath = path.join(tree.libReal, ...relPosix.split('/'));
        const resolvedTarget = path.resolve(path.dirname(srcLinkPath), linkTarget);
        const targetStat = fs.statSync(resolvedTarget);
        if (targetStat.isDirectory()) {
          fs.symlinkSync(resolvedTarget, dstLink, 'junction');
          markerFiles[relPosix] = {
            size: Buffer.byteLength(linkTarget, 'utf8'),
            sha256: sha256String(linkTarget),
            hardlink: false,
            symlink: linkTarget,
          };
        } else {
          const { hardlink } = hardlinkOrCopy(resolvedTarget, dstLink, targetStat.mode & 0o777);
          if (!hardlink) allRegularHardlinked = false;
          const mirrorMtimeMs = hardlink ? targetStat.mtimeMs : fs.lstatSync(dstLink).mtimeMs;
          markerFiles[relPosix] = {
            size: targetStat.size,
            mtimeMs: mirrorMtimeMs,
            ...(hardlink ? {} : { libMtimeMs: targetStat.mtimeMs }),
            sha256: sha256File(resolvedTarget),
            hardlink,
          };
        }
      }
    }

    // Sort keys deterministically in marker
    const sortedMarkerFiles = {};
    for (const k of Object.keys(markerFiles).sort(cmpAscii)) {
      sortedMarkerFiles[k] = markerFiles[k];
    }

    const marker = {
      managedBy: 'orca-skill',
      version: MIRROR_MARKER_VERSION,
      skill: skillName,
      library: tree.libReal,
      files: sortedMarkerFiles,
    };
    writeFileAtomic(
      path.join(tmpNew, MIRROR_MARKER_FILENAME),
      JSON.stringify(marker, null, 2) + '\n'
    );

    // Swap into place
    let hadExisting = false;
    try {
      fs.lstatSync(destPath);
      hadExisting = true;
    } catch {
      hadExisting = false;
    }

    if (!hadExisting) {
      renameSyncSafe(tmpNew, destPath);
    } else {
      renameSyncSafe(destPath, tmpOld);
      try {
        renameSyncSafe(tmpNew, destPath);
      } catch (swapErr) {
        try {
          if (!fs.existsSync(destPath)) {
            renameSyncSafe(tmpOld, destPath);
          }
        } catch {
          // ignore rollback error
        }
        throw swapErr;
      }

      // Safely remove old entry (either legacy symlink or old mirror directory)
      try {
        const oldStat = fs.lstatSync(tmpOld);
        if (oldStat.isSymbolicLink() || !oldStat.isDirectory()) {
          unlinkSyncSafe(tmpOld);
        } else {
          safeRemoveDirectory(tmpOld);
        }
      } catch {
        // best-effort cleanup of swapped-out temp dir
      }
    }
  } catch (err) {
    try {
      const st = fs.lstatSync(tmpNew);
      if (st.isDirectory() && !st.isSymbolicLink()) {
        safeRemoveDirectory(tmpNew);
      } else {
        unlinkSyncSafe(tmpNew);
      }
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  return {
    status: 'linked',
    owned: true,
    mode: 'mirror',
    hardlinked: allRegularHardlinked,
    path: destPath,
    target: tree.libReal,
  };
}
