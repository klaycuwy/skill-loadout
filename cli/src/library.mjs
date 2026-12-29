import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  MAX_TAGS_PER_SKILL,
  MAX_TAG_LENGTH,
  META_FILENAME,
  META_VERSION,
  SKILL_FILENAME,
  SKILL_NAME_RE,
  TAG_CONTROL_CHAR_RE,
  TRASH_DIRNAME,
  TRASH_META_DIRNAME,
  TRASH_META_VERSION,
} from './constants.mjs';
import { isGitMetadataEntry, isValidSkillName, makeError, pathsEqual, writeFileAtomic } from './fs-utils.mjs';
import { parseSkillFrontmatter } from './frontmatter.mjs';
import { createNameMap } from './record.mjs';
import { MODIFIED_TRASH_REASON, hasSkillFile } from './modified.mjs';

// ---------------------------------------------------------------------------
// Library inspection
// ---------------------------------------------------------------------------

export function getLibrarySkillsDir(libraryRoot) {
  return path.join(libraryRoot, 'skills');
}

export function getExpectedSkillDir(libraryRoot, skillName) {
  return path.join(getLibrarySkillsDir(libraryRoot), skillName);
}

export function getTrashRoot(libraryRoot) {
  return path.join(libraryRoot, TRASH_DIRNAME);
}

export function getTrashMetaDir(libraryRoot) {
  return path.join(getTrashRoot(libraryRoot), TRASH_META_DIRNAME);
}

function getTrashMetaPath(libraryRoot, id) {
  return path.join(getTrashMetaDir(libraryRoot), `${id}.json`);
}

export function isValidTrashId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 255 && !id.includes('..') && SKILL_NAME_RE.test(id);
}

/**
 * Builds a filesystem-safe trash directory id `<prefix>-<ts>[suffix]` whose filename and
 * `<id>.json` sidecar stay within the 255-byte NAME_MAX limit even for very long skill names.
 */
function buildTrashEntryId(skillName, ts, suffix = '') {
  const tail = `-${ts}${suffix}`;
  // Leave headroom for ".<id>.json.tmp.<pid>.<hex>" (~35 chars) so atomic sidecar writes stay <= 255 bytes.
  const maxPrefixLen = Math.max(1, 220 - tail.length);
  const prefix = skillName.length > maxPrefixLen ? skillName.slice(0, maxPrefixLen) : skillName;
  return `${prefix}${tail}`;
}

export function allocateTrashPath(libraryRoot, skillName, ts, excludePath = null) {
  const trashRoot = getTrashRoot(libraryRoot);
  fs.mkdirSync(trashRoot, { recursive: true });
  let id = buildTrashEntryId(skillName, ts);
  let candidate = path.join(trashRoot, id);
  if (fs.existsSync(candidate) || (excludePath && pathsEqual(candidate, excludePath))) {
    id = buildTrashEntryId(skillName, ts, `-${crypto.randomBytes(3).toString('hex')}`);
    candidate = path.join(trashRoot, id);
  }
  return { id, path: candidate };
}

export function parseTrashIdFallback(id) {
  const m = /^(.+)-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?(?:-[a-f0-9]+)?$/.exec(id);
  if (m && isValidSkillName(m[1])) {
    return {
      name: m[1],
      trashedAt: `${m[2]}-${m[3]}-${m[4]}T${m[5]}:${m[6]}:${m[7]}.000Z`,
    };
  }
  return { name: id, trashedAt: null };
}

export function writeTrashMetaBestEffort(libraryRoot, id, info) {
  try {
    const metaDir = getTrashMetaDir(libraryRoot);
    fs.mkdirSync(metaDir, { recursive: true });
    const record = {
      version: TRASH_META_VERSION,
      id,
      name: info.name,
      trashedAt: info.trashedAt || new Date().toISOString(),
      reason: info.reason || 'remove',
      ...(info.from ? { from: info.from } : {}),
      ...(info.meta && typeof info.meta === 'object' && !Array.isArray(info.meta) ? { meta: info.meta } : {}),
    };
    writeFileAtomic(getTrashMetaPath(libraryRoot, id), JSON.stringify(record, null, 2) + '\n');
  } catch {
    // best-effort metadata sidecar; never fail the move itself
  }
}

export function readTrashMeta(libraryRoot, id) {
  try {
    const raw = fs.readFileSync(getTrashMetaPath(libraryRoot, id), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // missing or unreadable sidecar
  }
  return null;
}

export function removeTrashMetaBestEffort(libraryRoot, id) {
  try {
    fs.rmSync(getTrashMetaPath(libraryRoot, id), { force: true });
  } catch {
    // ignore
  }
}

export function isValidTrashSkillDir(libraryRoot, id) {
  const entryDir = path.join(getTrashRoot(libraryRoot), id);
  try {
    const lst = fs.lstatSync(entryDir);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return false;
  } catch {
    return false;
  }
  // An edited copy can lack SKILL.md because that file is what the user deleted. The rest must
  // still be visible in the trash, not silently lost there.
  return hasSkillFile(entryDir) || readTrashMeta(libraryRoot, id)?.reason === MODIFIED_TRASH_REASON;
}

export function countTrashEntries(libraryRoot) {
  const trashRoot = getTrashRoot(libraryRoot);
  let entries;
  try {
    entries = fs.readdirSync(trashRoot, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries) {
    // Fast path for `list`: avoids per-entry lstat/stat(SKILL.md); full validation runs in `trash list`.
    if (entry.isDirectory() && isValidTrashId(entry.name)) count++;
  }
  return count;
}

export function readTrashEntries(libraryRoot) {
  const trashRoot = getTrashRoot(libraryRoot);
  let entries;
  try {
    entries = fs.readdirSync(trashRoot, { withFileTypes: true });
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return [];
    throw err;
  }

  const items = [];
  for (const entry of entries) {
    const id = entry.name;
    if (!isValidTrashId(id)) continue;
    const entryDir = path.join(trashRoot, id);
    if (!isValidTrashSkillDir(libraryRoot, id)) continue;

    const sidecar = readTrashMeta(libraryRoot, id);
    const fallback = parseTrashIdFallback(id);
    const name = sidecar && isValidSkillName(sidecar.name) ? sidecar.name : fallback.name;

    let fm = { name: null, description: '' };
    try {
      fm = parseSkillFrontmatter(fs.readFileSync(path.join(entryDir, SKILL_FILENAME), 'utf8'));
    } catch {
      // tolerate unreadable SKILL.md
    }

    let trashedAt = typeof sidecar?.trashedAt === 'string' && sidecar.trashedAt ? sidecar.trashedAt : fallback.trashedAt;
    if (!trashedAt) {
      try {
        trashedAt = fs.statSync(entryDir).mtime.toISOString();
      } catch {
        trashedAt = new Date(0).toISOString();
      }
    }

    const rawTags = Array.isArray(sidecar?.meta?.tags) ? sidecar.meta.tags : [];
    const tags = rawTags.filter((t) => typeof t === 'string' && t.trim().length > 0);
    const reason = typeof sidecar?.reason === 'string' && sidecar.reason ? sidecar.reason : 'remove';

    items.push({
      id,
      name,
      displayName: fm.name || name,
      description: fm.description || '',
      trashedAt,
      reason,
      // Where an edited copy came from, and whether it can become a library skill again.
      ...(typeof sidecar?.from?.path === 'string' ? { from: sidecar.from.path } : {}),
      ...(hasSkillFile(entryDir) ? {} : { restorable: false }),
      tags,
      fileCount: countRegularFiles(entryDir),
      existsInLibrary: isValidSkillName(name) ? hasValidSkillInLibrary(libraryRoot, name) : false,
    });
  }

  items.sort((a, b) => {
    if (a.trashedAt !== b.trashedAt) return a.trashedAt > b.trashedAt ? -1 : 1;
    return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
  });
  return items;
}

export function hasValidSkillInLibrary(libraryRoot, skillName) {
  const skillDir = getExpectedSkillDir(libraryRoot, skillName);
  const skillMd = path.join(skillDir, SKILL_FILENAME);
  try {
    const dirStat = fs.statSync(skillDir);
    if (!dirStat.isDirectory()) return false;
    const mdStat = fs.statSync(skillMd);
    return mdStat.isFile();
  } catch {
    return false;
  }
}

export function readLibrarySkills(libraryRoot) {
  const skillsDir = getLibrarySkillsDir(libraryRoot);
  const skills = new Map();
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return skills;
    }
    throw err;
  }

  for (const entry of entries) {
    const name = entry.name;
    if (!isValidSkillName(name)) continue;
    if (!hasValidSkillInLibrary(libraryRoot, name)) continue;
    const skillDir = getExpectedSkillDir(libraryRoot, name);
    const skillMdPath = path.join(skillDir, SKILL_FILENAME);
    let fm = { name: null, description: '' };
    try {
      const content = fs.readFileSync(skillMdPath, 'utf8');
      fm = parseSkillFrontmatter(content);
    } catch {
      // Tolerate unreadable/corrupt frontmatter
    }
    skills.set(name, {
      name,
      displayName: fm.name || name,
      description: fm.description || '',
      path: skillDir,
    });
  }

  return skills;
}

// ---------------------------------------------------------------------------
// Library metadata (<lib>/meta.json) & Tag validation
// ---------------------------------------------------------------------------

export function getMetaPath(libraryRoot) {
  return path.join(libraryRoot, META_FILENAME);
}

export function validateAndNormalizeTags(rawTags) {
  const seen = new Set();
  const normalized = [];

  for (const raw of rawTags) {
    if (typeof raw !== 'string') {
      return { ok: false, error: makeError('INVALID_TAG', 'Tag must be a string') };
    }
    if (TAG_CONTROL_CHAR_RE.test(raw)) {
      return {
        ok: false,
        error: makeError('INVALID_TAG', `Invalid tag ${JSON.stringify(raw)}: control characters and newlines are not allowed`),
      };
    }
    if (raw.includes(',')) {
      return {
        ok: false,
        error: makeError('INVALID_TAG', `Invalid tag "${raw}": commas are not allowed`),
      };
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const codePointLen = Array.from(trimmed).length;
    if (codePointLen > MAX_TAG_LENGTH) {
      return {
        ok: false,
        error: makeError(
          'INVALID_TAG',
          `Invalid tag "${trimmed}": exceeds maximum length of ${MAX_TAG_LENGTH} characters (got ${codePointLen})`
        ),
      };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
      if (normalized.length > MAX_TAGS_PER_SKILL) {
        return {
          ok: false,
          error: makeError('INVALID_TAG', `Too many tags: maximum is ${MAX_TAGS_PER_SKILL} per skill`),
        };
      }
    }
  }

  return { ok: true, tags: normalized };
}

export function validateSingleTag(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: makeError('INVALID_TAG', 'Tag must be a string') };
  }
  if (TAG_CONTROL_CHAR_RE.test(raw)) {
    return {
      ok: false,
      error: makeError('INVALID_TAG', `Invalid tag ${JSON.stringify(raw)}: control characters and newlines are not allowed`),
    };
  }
  if (raw.includes(',')) {
    return {
      ok: false,
      error: makeError('INVALID_TAG', `Invalid tag "${raw}": commas are not allowed`),
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: makeError('INVALID_TAG', 'Tag/category must not be empty'),
    };
  }
  const codePointLen = Array.from(trimmed).length;
  if (codePointLen > MAX_TAG_LENGTH) {
    return {
      ok: false,
      error: makeError(
        'INVALID_TAG',
        `Invalid tag "${trimmed}": exceeds maximum length of ${MAX_TAG_LENGTH} characters (got ${codePointLen})`
      ),
    };
  }
  return { ok: true, tag: trimmed };
}

export function readLibraryMeta(libraryRoot) {
  const metaPath = getMetaPath(libraryRoot);
  let raw;
  try {
    raw = fs.readFileSync(metaPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: true, exists: false, path: metaPath, data: { version: META_VERSION, skills: createNameMap() } };
    }
    return {
      ok: false,
      error: makeError('IO_ERROR', `Failed to read ${metaPath}: ${err.message}`, { path: metaPath }),
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: makeError('INVALID_META', `Malformed JSON in ${metaPath}: ${err.message}`, { path: metaPath }),
    };
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    parsed.version !== META_VERSION ||
    (parsed.skills !== undefined && (typeof parsed.skills !== 'object' || parsed.skills === null || Array.isArray(parsed.skills))) ||
    (parsed.globalCategories !== undefined &&
      (!Array.isArray(parsed.globalCategories) || !parsed.globalCategories.every((x) => typeof x === 'string')))
  ) {
    return {
      ok: false,
      error: makeError(
        'INVALID_META',
        `Invalid schema in ${metaPath}: expected { "version": ${META_VERSION}, "skills": { ... }, "globalCategories"?: string[] }`,
        { path: metaPath }
      ),
    };
  }

  // Copy into a prototype-less map; see createNameMap().
  parsed.skills = Object.assign(createNameMap(), parsed.skills || {});
  return { ok: true, exists: true, path: metaPath, data: parsed };
}

export function writeLibraryMeta(libraryRoot, data) {
  const metaPath = getMetaPath(libraryRoot);
  fs.mkdirSync(libraryRoot, { recursive: true });
  writeFileAtomic(metaPath, JSON.stringify(data, null, 2) + '\n');
  return metaPath;
}

export function getSkillTagsFromMeta(metaData, skillName) {
  const entry = metaData && metaData.skills && metaData.skills[skillName];
  if (!entry || typeof entry !== 'object' || !Array.isArray(entry.tags)) {
    return [];
  }
  return entry.tags.filter((t) => typeof t === 'string');
}

export function getGlobalCategoriesFromMeta(metaData) {
  if (!metaData || !Array.isArray(metaData.globalCategories)) {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const cat of metaData.globalCategories) {
    if (typeof cat === 'string' && cat.length > 0 && !seen.has(cat)) {
      seen.add(cat);
      out.push(cat);
    }
  }
  return out;
}

/** Turned off globally on its own (`global skill <name> off`), whatever its categories say. */
export function isSkillGlobalOff(metaData, skillName) {
  return metaData?.skills?.[skillName]?.globalOff === true;
}

/** Whether the skill is global: in a global category and not turned off on its own. */
export function isSkillGlobal(metaData, skillName) {
  return !isSkillGlobalOff(metaData, skillName) && isInGlobalCategory(metaData, skillName);
}

/** The categories alone. Only for deciding what a category covers; everyone else asks isSkillGlobal. */
export function isInGlobalCategory(metaData, skillName) {
  const globalCats = getGlobalCategoriesFromMeta(metaData);
  if (globalCats.length === 0) return false;
  const gcSet = new Set(globalCats);
  const tags = getSkillTagsFromMeta(metaData, skillName);
  return tags.some((t) => gcSet.has(t));
}

export function countRegularFiles(dirPath) {
  let count = 0;
  function walk(curDir) {
    let dirents;
    try {
      dirents = fs.readdirSync(curDir, { withFileTypes: true });
    } catch {
      return;
    }
    // The dirent already knows its type: no stat per file (slow on Windows).
    for (const d of dirents) {
      if (d.isSymbolicLink() || isGitMetadataEntry(d.name)) continue;
      if (d.isDirectory()) {
        walk(path.join(curDir, d.name));
      } else if (d.isFile()) {
        count++;
      }
    }
  }
  walk(dirPath);
  return count;
}
