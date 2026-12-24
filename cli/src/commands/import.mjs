import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  EXIT_CODES,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_FILES,
  IS_WINDOWS,
  SKILL_FILENAME,
  SKILL_NAME_RE,
} from '../constants.mjs';
import {
  canonicalPath,
  cmpAscii,
  expandHome,
  formatTimestamp,
  isGitMetadataEntry,
  isValidSkillName,
  makeError,
  normalizePathForCompare,
  renameSyncSafe,
  rmDirBestEffort,
} from '../fs-utils.mjs';
import {
  allocateTrashPath,
  getLibrarySkillsDir,
  readLibraryMeta,
  removeTrashMetaBestEffort,
  writeTrashMetaBestEffort,
} from '../library.mjs';
import { chooseExitCode } from './list.mjs';
import { resyncReplacedSkill } from './install.mjs';

// ---------------------------------------------------------------------------
// Import command (safe recursive scan + copy with limits and symlink guard)
// ---------------------------------------------------------------------------

export function isPathInside(rootReal, candidateReal, platform = process.platform) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const rootNorm = normalizePathForCompare(rootReal, platform);
  const candNorm = normalizePathForCompare(candidateReal, platform);
  if (candNorm === rootNorm) return true;
  const prefix = rootNorm.endsWith(pathMod.sep) ? rootNorm : rootNorm + pathMod.sep;
  return candNorm.startsWith(prefix);
}

/**
 * Walk sourceDir without following symlinks outside sourceDir.
 * Collects a flat plan of entries to create and validates counts, byte size,
 * and symlink containment before touching destination.
 */
export function scanImportSource(sourceReal) {
  const entries = []; // { relPath, type: 'dir' | 'file' | 'symlink', mode, srcPath, linkTarget? }
  let fileCount = 0;
  let totalBytes = 0;

  function walk(curDir, relPrefix) {
    const dirents = fs.readdirSync(curDir, { withFileTypes: true });
    // Deterministic ordering
    dirents.sort((a, b) => cmpAscii(a.name, b.name));

    for (const d of dirents) {
      // Neither copied nor counted: a clone's history can be larger than the skill itself.
      if (isGitMetadataEntry(d.name)) continue;
      const srcPath = path.join(curDir, d.name);
      const relPath = relPrefix ? path.join(relPrefix, d.name) : d.name;
      const lst = fs.lstatSync(srcPath);

      if (lst.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(srcPath);
        const lexicalTarget = path.resolve(path.dirname(srcPath), rawTarget);
        const canonicalTarget = canonicalPath(lexicalTarget);

        // First verify lexical/canonical resolution does not leave sourceReal
        if (!isPathInside(sourceReal, canonicalTarget)) {
          return {
            ok: false,
            error: makeError(
              'SYMLINK_ESCAPE',
              `Refusing import: symlink "${relPath}" points outside source directory (${rawTarget})`,
              { path: srcPath }
            ),
          };
        }

        // If target exists, verify its realpath also stays inside sourceReal
        try {
          const realTarget = fs.realpathSync(srcPath);
          if (!isPathInside(sourceReal, realTarget)) {
            return {
              ok: false,
              error: makeError(
                'SYMLINK_ESCAPE',
                `Refusing import: symlink "${relPath}" resolves outside source directory (${rawTarget})`,
                { path: srcPath }
              ),
            };
          }
          // Re-express as relative symlink inside the copied tree
          const relTarget = path.relative(path.dirname(srcPath), realTarget);
          fileCount++;
          if (fileCount > IMPORT_MAX_FILES) {
            return {
              ok: false,
              error: makeError(
                'IMPORT_TOO_MANY_FILES',
                `Refusing import: exceeds maximum of ${IMPORT_MAX_FILES} files`,
                { path: sourceReal }
              ),
            };
          }
          entries.push({ relPath, type: 'symlink', srcPath, linkTarget: relTarget });
        } catch {
          // Dangling symlink pointing inside sourceReal: still reject broken symlinks or preserve?
          // Preserve relative target if inside sourceReal, without following it.
          const relTarget = path.relative(path.dirname(srcPath), canonicalTarget);
          fileCount++;
          if (fileCount > IMPORT_MAX_FILES) {
            return {
              ok: false,
              error: makeError(
                'IMPORT_TOO_MANY_FILES',
                `Refusing import: exceeds maximum of ${IMPORT_MAX_FILES} files`,
                { path: sourceReal }
              ),
            };
          }
          entries.push({ relPath, type: 'symlink', srcPath, linkTarget: relTarget });
        }
        continue;
      }

      if (lst.isDirectory()) {
        entries.push({ relPath, type: 'dir', mode: lst.mode & 0o777, srcPath });
        const sub = walk(srcPath, relPath);
        if (!sub.ok) return sub;
        continue;
      }

      if (lst.isFile()) {
        fileCount++;
        if (fileCount > IMPORT_MAX_FILES) {
          return {
            ok: false,
            error: makeError(
              'IMPORT_TOO_MANY_FILES',
              `Refusing import: exceeds maximum of ${IMPORT_MAX_FILES} files`,
              { path: sourceReal }
            ),
          };
        }
        totalBytes += lst.size;
        if (totalBytes > IMPORT_MAX_BYTES) {
          return {
            ok: false,
            error: makeError(
              'IMPORT_TOO_LARGE',
              `Refusing import: exceeds maximum size of ${IMPORT_MAX_BYTES} bytes (50 MiB)`,
              { path: sourceReal }
            ),
          };
        }
        entries.push({ relPath, type: 'file', mode: lst.mode & 0o777, srcPath });
        continue;
      }

      return {
        ok: false,
        error: makeError(
          'UNSUPPORTED_FILE_TYPE',
          `Refusing import: unsupported file type at "${relPath}"`,
          { path: srcPath }
        ),
      };
    }
    return { ok: true };
  }

  const walkRes = walk(sourceReal, '');
  if (!walkRes.ok) return walkRes;
  return { ok: true, entries, fileCount, totalBytes };
}

export function cmdImport({ workspace, library, home, sourcePath, explicitName, replace }) {
  if (!sourcePath) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        errors: [makeError('USAGE_ERROR', 'import requires a source folder path')],
      },
    };
  }

  const resolvedArg = path.resolve(expandHome(sourcePath));
  let srcStat;
  try {
    srcStat = fs.statSync(resolvedArg);
  } catch (err) {
    const code = err && err.code === 'ENOENT' ? 'SOURCE_NOT_FOUND' : 'IO_ERROR';
    const exitCode = code === 'SOURCE_NOT_FOUND' ? EXIT_CODES.NOT_FOUND : EXIT_CODES.FAILURE;
    return {
      exitCode,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        source: resolvedArg,
        errors: [makeError(code, `Source path not found or inaccessible: ${resolvedArg}`, { path: resolvedArg })],
      },
    };
  }

  if (!srcStat.isDirectory()) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        source: resolvedArg,
        errors: [makeError('INVALID_SOURCE', `Source path is not a directory: ${resolvedArg}`, { path: resolvedArg })],
      },
    };
  }

  const sourceReal = fs.realpathSync(resolvedArg);
  const skillName = explicitName !== undefined ? explicitName : path.basename(sourceReal);

  if (!isValidSkillName(skillName)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        errors: [
          makeError(
            'INVALID_NAME',
            `Invalid skill name "${skillName}": must match ${SKILL_NAME_RE} without path separators or "..", and must not be a reserved name (Object.prototype keys such as toString, Windows device names such as CON, or a trailing ".")`,
            { name: skillName }
          ),
        ],
      },
    };
  }

  // Scan first (catches escaping SKILL.md symlink as well as limits)
  const scan = scanImportSource(sourceReal);
  if (!scan.ok) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        errors: [scan.error],
      },
    };
  }

  // Verify SKILL.md exists as a file inside sourceReal
  const skillMdPath = path.join(sourceReal, SKILL_FILENAME);
  let hasSkillMd = false;
  try {
    hasSkillMd = fs.statSync(skillMdPath).isFile();
  } catch {
    hasSkillMd = false;
  }
  if (!hasSkillMd) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        errors: [
          makeError('MISSING_SKILL_MD', `Source folder must contain ${SKILL_FILENAME}: ${sourceReal}`, {
            name: skillName,
            path: skillMdPath,
          }),
        ],
      },
    };
  }

  const libSkillsDir = getLibrarySkillsDir(library);
  const destDir = path.join(libSkillsDir, skillName);

  // Refuse importing a skill onto itself
  if (fs.existsSync(destDir) && canonicalPath(destDir) === sourceReal) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        destination: destDir,
        errors: [
          makeError('IMPORT_SAME_PATH', `Source and destination are the same directory: ${destDir}`, {
            name: skillName,
            path: destDir,
          }),
        ],
      },
    };
  }

  const destExists = (() => {
    try {
      fs.lstatSync(destDir);
      return true;
    } catch {
      return false;
    }
  })();

  if (destExists && !replace) {
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        destination: destDir,
        errors: [
          makeError(
            'SKILL_ALREADY_EXISTS',
            `Skill "${skillName}" already exists in library at ${destDir}; pass --replace to overwrite`,
            { name: skillName, path: destDir }
          ),
        ],
      },
    };
  }

  fs.mkdirSync(libSkillsDir, { recursive: true });
  const stagingDir = path.join(libSkillsDir, `.staging-${skillName}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);

  let trashedPath = null;
  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    for (const entry of scan.entries) {
      const outPath = path.join(stagingDir, entry.relPath);
      if (entry.type === 'dir') {
        fs.mkdirSync(outPath, { recursive: true, mode: entry.mode });
      } else if (entry.type === 'file') {
        fs.copyFileSync(entry.srcPath, outPath);
        try {
          fs.chmodSync(outPath, entry.mode);
        } catch {
          // ignore chmod failures on filesystems that do not support it
        }
      } else if (entry.type === 'symlink') {
        try {
          fs.symlinkSync(entry.linkTarget, outPath);
        } catch (symErr) {
          if (!IS_WINDOWS || !symErr || (symErr.code !== 'EPERM' && symErr.code !== 'EACCES')) {
            throw symErr;
          }
          const resolvedSrc = path.resolve(path.dirname(entry.srcPath), entry.linkTarget);
          const targetStat = fs.statSync(resolvedSrc);
          if (targetStat.isDirectory()) {
            fs.symlinkSync(resolvedSrc, outPath, 'junction');
          } else {
            fs.copyFileSync(resolvedSrc, outPath);
          }
        }
      }
    }

    let trashedId = null;
    if (destExists) {
      const ts = formatTimestamp();
      const alloc = allocateTrashPath(library, skillName, ts);
      const existingMetaRes = readLibraryMeta(library);
      const prevSkillMeta =
        existingMetaRes.ok &&
        existingMetaRes.data.skills &&
        Object.prototype.hasOwnProperty.call(existingMetaRes.data.skills, skillName)
          ? existingMetaRes.data.skills[skillName]
          : null;
      renameSyncSafe(destDir, alloc.path);
      trashedPath = alloc.path;
      trashedId = alloc.id;
      writeTrashMetaBestEffort(library, trashedId, {
        name: skillName,
        trashedAt: new Date().toISOString(),
        reason: 'replace',
        meta: prevSkillMeta,
      });
    }

    try {
      renameSyncSafe(stagingDir, destDir);
    } catch (renameErr) {
      // Roll back trash move if final rename fails
      if (trashedPath && !fs.existsSync(destDir)) {
        try {
          renameSyncSafe(trashedPath, destDir);
          if (trashedId) removeTrashMetaBestEffort(library, trashedId);
        } catch {
          // ignore rollback error
        }
      }
      throw renameErr;
    }
  } catch (err) {
    rmDirBestEffort(stagingDir);
    return {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: 'import',
        workspace,
        library,
        name: skillName,
        source: sourceReal,
        destination: destDir,
        errors: [makeError('IO_ERROR', `Failed to import skill "${skillName}": ${err.message}`, { name: skillName, path: destDir })],
      },
    };
  }

  // (v1.0.0 review A#10) Replacing the library folder changes its inode; rebuild mirrors in every
  // workspace where the skill is enabled instead of leaving them on the old copy.
  const errors = destExists ? resyncReplacedSkill(library, home, skillName) : [];
  const exitCode = chooseExitCode(errors);
  return {
    exitCode,
    payload: {
      ok: exitCode === EXIT_CODES.OK,
      command: 'import',
      workspace,
      library,
      name: skillName,
      source: sourceReal,
      destination: canonicalPath(destDir),
      replaced: destExists,
      trashedPath,
      fileCount: scan.fileCount,
      totalBytes: scan.totalBytes,
      errors,
    },
  };
}
