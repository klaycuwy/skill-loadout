import fs from 'node:fs';
import path from 'node:path';
import { AGENT_ID_SET, ALL_AGENT_IDS, RECORD_FILENAME, RECORD_VERSION } from './constants.mjs';
import {
  cmpAscii,
  isValidSkillName,
  makeError,
  normalizeAgents,
  writeFileAtomic,
} from './fs-utils.mjs';

// ---------------------------------------------------------------------------
// Workspace record (.orca-skills.json)
// ---------------------------------------------------------------------------

function getRecordPath(workspace) {
  return path.join(workspace, RECORD_FILENAME);
}

/**
 * Skill-name-keyed maps (record `enabled`, meta `skills`) are built without a prototype, so a
 * lookup such as `enabled[name]` can never hit an inherited Object.prototype member
 * (`toString`, `constructor`, ...) and return a function instead of `undefined`.
 * isValidSkillName() refuses those names too; this is the second line of defence for records or
 * meta files written by older versions or by hand. JSON.stringify/Object.keys work unchanged.
 */
export function createNameMap() {
  return Object.create(null);
}

export function normalizeEnabledMap(enabledMap) {
  const out = createNameMap();
  const keys = Object.keys(enabledMap).sort(cmpAscii);
  for (const name of keys) {
    const norm = normalizeAgents(enabledMap[name] || []);
    if (norm.length > 0) {
      out[name] = norm;
    }
  }
  return out;
}

export function cloneEnabledMap(enabledMap) {
  const out = createNameMap();
  for (const [k, v] of Object.entries(enabledMap || {})) {
    out[k] = [...v];
  }
  return out;
}

export function readRecord(workspace) {
  const recordPath = getRecordPath(workspace);
  let raw;
  try {
    raw = fs.readFileSync(recordPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return {
        ok: true,
        exists: false,
        path: recordPath,
        diskVersion: null,
        record: { version: RECORD_VERSION, enabled: {} },
      };
    }
    return {
      ok: false,
      error: makeError('RECORD_READ_ERROR', `Failed to read ${recordPath}: ${err.message}`, { path: recordPath }),
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: makeError('INVALID_RECORD', `Malformed JSON in ${recordPath}: ${err.message}`, { path: recordPath }),
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: makeError(
        'INVALID_RECORD',
        `Invalid schema in ${recordPath}: expected object with version 1 or 2`,
        { path: recordPath }
      ),
    };
  }

  // v1 back-compat: { version: 1, enabled: string[] } -> each listed skill = all four agents
  if (parsed.version === 1) {
    if (!Array.isArray(parsed.enabled) || !parsed.enabled.every((x) => typeof x === 'string')) {
      return {
        ok: false,
        error: makeError(
          'INVALID_RECORD',
          `Invalid schema in ${recordPath}: expected { "version": 1, "enabled": string[] }`,
          { path: recordPath }
        ),
      };
    }
    const enabledObj = createNameMap();
    for (const name of Array.from(new Set(parsed.enabled)).sort(cmpAscii)) {
      enabledObj[name] = [...ALL_AGENT_IDS];
    }
    return {
      ok: true,
      exists: true,
      path: recordPath,
      diskVersion: 1,
      record: { version: RECORD_VERSION, enabled: enabledObj },
    };
  }

  // v2: { version: 2, enabled: { "<skill>": string[] } }
  if (parsed.version === RECORD_VERSION) {
    if (!parsed.enabled || typeof parsed.enabled !== 'object' || Array.isArray(parsed.enabled)) {
      return {
        ok: false,
        error: makeError(
          'INVALID_RECORD',
          `Invalid schema in ${recordPath}: expected { "version": ${RECORD_VERSION}, "enabled": { "<skill>": string[] } }`,
          { path: recordPath }
        ),
      };
    }
    const enabledObj = createNameMap();
    for (const name of Object.keys(parsed.enabled).sort(cmpAscii)) {
      // A key that is not a valid skill name (e.g. "../../etc/passwd" in a hand-edited or
      // untrusted .orca-skills.json) would otherwise be joined into paths by list/doctor and probe
      // files outside the workspace (v1.0.0 review D8). Such keys are ignored.
      if (!isValidSkillName(name)) continue;
      const val = parsed.enabled[name];
      if (!Array.isArray(val) || !val.every((x) => typeof x === 'string' && AGENT_ID_SET.has(x))) {
        return {
          ok: false,
          error: makeError(
            'INVALID_RECORD',
            `Invalid agent list for "${name}" in ${recordPath}: expected array of ${ALL_AGENT_IDS.join(', ')}`,
            { path: recordPath }
          ),
        };
      }
      const norm = normalizeAgents(val);
      if (norm.length > 0) {
        enabledObj[name] = norm;
      }
    }
    return {
      ok: true,
      exists: true,
      path: recordPath,
      diskVersion: 2,
      record: { version: RECORD_VERSION, enabled: enabledObj },
    };
  }

  return {
    ok: false,
    error: makeError(
      'INVALID_RECORD',
      `Invalid schema in ${recordPath}: unsupported record version ${JSON.stringify(parsed.version)}`,
      { path: recordPath }
    ),
  };
}

export function writeRecord(workspace, enabledMap) {
  const recordPath = getRecordPath(workspace);
  const normalized = normalizeEnabledMap(enabledMap);
  const record = { version: RECORD_VERSION, enabled: normalized };
  writeFileAtomic(recordPath, JSON.stringify(record, null, 2) + '\n');
  return { path: recordPath, exists: true, ...record };
}
