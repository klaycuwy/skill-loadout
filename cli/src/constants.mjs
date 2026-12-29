/**
 * orca-skill: Server-side CLI to manage workspace skill symlinks across
 * Claude Code, Codex, Antigravity, and CodeBuddy from a shared library.
 *
 * Zero external dependencies — Node.js built-ins only (Node 20+, same minimum as the install
 * scripts and the plugin check).
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveHomeDir } from './fs-utils.mjs';
import { isSkillGlobal, isSkillGlobalOff } from './library.mjs';

// The bundle gets the version of plugin/orca-plugin.json (scripts/bundle-cli.mjs): that file is the
// only place a release changes it. This value is what running cli/src directly reports.
export const CLI_VERSION = '0.0.0-src';
export const RECORD_FILENAME = '.orca-skills.json';
export const RECORD_VERSION = 2;
export const SKILL_FILENAME = 'SKILL.md';
export const MIRROR_MARKER_FILENAME = '.orca-skill-managed.json';
export const MIRROR_MARKER_VERSION = 1;
export const META_FILENAME = 'meta.json';
export const META_VERSION = 1;
export const WORKSPACES_FILENAME = 'workspaces.json';
export const WORKSPACES_VERSION = 1;
/** Held while a command changes the library or a workspace; see lock.mjs. */
export const LOCK_FILENAME = '.orca-skill.lock';
export const TRASH_DIRNAME = '.trash';
export const TRASH_META_DIRNAME = '.meta';
export const TRASH_META_VERSION = 1;

export const MAX_TAG_LENGTH = 32;
export const MAX_TAGS_PER_SKILL = 20;
export const TAG_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/;

export const IMPORT_MAX_FILES = 2000;
export const IMPORT_MAX_BYTES = 50 * 1024 * 1024; // 50 MiB

export const GIT_EXCLUDE_BEGIN = '# >>> orca-skill (managed)';
export const GIT_EXCLUDE_END = '# <<< orca-skill (managed)';

/**
 * Canonical agent definitions (ordered).
 */
export const AGENTS = Object.freeze([
  Object.freeze({ id: 'claude', label: 'Claude', dirs: Object.freeze(['.claude/skills']) }),
  Object.freeze({ id: 'antigravity', label: 'Antigravity', dirs: Object.freeze(['.agent/skills', '.agents/skills']) }),
  Object.freeze({ id: 'codebuddy', label: 'CodeBuddy', dirs: Object.freeze(['.codebuddy/skills']) }),
  Object.freeze({ id: 'codex', label: 'Codex', dirs: Object.freeze(['.agents/skills']) }),
]);

export const ALL_AGENT_IDS = Object.freeze(AGENTS.map((a) => a.id));
export const AGENT_ID_SET = new Set(ALL_AGENT_IDS);

export const IS_WINDOWS = process.platform === 'win32';
// Probe the workspace host without running programs from its PATH. Shared
// .agents/skills and the Gemini home alone do not identify an installation.
export function installedAgents() {
  const home = resolveHomeDir();
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extensions = IS_WINDOWS ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  return ALL_AGENT_IDS.filter((id) => {
    const configs = id === 'antigravity' ? ['.gemini/config/skills', '.gemini/antigravity'] : ['.' + id];
    if (configs.some((dir) => {
      try {
        return fs.statSync(path.join(home, dir)).isDirectory();
      } catch {
        return false;
      }
    })) return true;

    const command = id === 'antigravity' ? 'agy' : id;
    return dirs.some((dir) => extensions.some((ext) => {
      const file = path.join(dir.replace(/^"|"$/g, ''), command + ext);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    }));
  });
}

const DEFAULT_LINK_MODE =
  IS_WINDOWS || process.env.ORCA_SKILL_LINK_MODE === 'mirror' ? 'mirror' : 'symlink';

/**
 * Single editable table of target project-level skill directories.
 * mode: 'symlink' creates a directory symlink; 'mirror' creates a real directory
 * holding independent copies of the files and an ownership marker.
 * On Windows, all targets default to 'mirror' so no Administrator / Developer Mode
 * symlink privilege is required.
 */
export const TARGETS = Object.freeze([
  Object.freeze({ id: 'claude', dir: '.claude/skills', mode: DEFAULT_LINK_MODE, agents: Object.freeze(['Claude Code']) }),
  Object.freeze({ id: 'agents', dir: '.agents/skills', mode: 'mirror', agents: Object.freeze(['Codex', 'Antigravity']) }),
  Object.freeze({ id: 'agent', dir: '.agent/skills', mode: 'mirror', agents: Object.freeze(['Antigravity']) }),
  Object.freeze({ id: 'codebuddy', dir: '.codebuddy/skills', mode: DEFAULT_LINK_MODE, agents: Object.freeze(['CodeBuddy']) }),
]);

/**
 * User-level global skill directories (under ORCA_SKILL_HOME || os.homedir()).
 */
export const GLOBAL_TARGETS = Object.freeze([
  Object.freeze({ id: 'claude', key: '~/.claude/skills', relDir: '.claude/skills', mode: DEFAULT_LINK_MODE, agents: Object.freeze(['Claude Code']) }),
  Object.freeze({ id: 'codebuddy', key: '~/.codebuddy/skills', relDir: '.codebuddy/skills', mode: DEFAULT_LINK_MODE, agents: Object.freeze(['CodeBuddy']) }),
  Object.freeze({ id: 'agents', key: '~/.agents/skills', relDir: '.agents/skills', mode: 'mirror', agents: Object.freeze(['Codex', 'Antigravity']) }),
]);
// A category still covers the original three targets. A local import adds only
// its actual folders, including private agent locations outside that set.
export const ALL_GLOBAL_TARGETS = [
  ...GLOBAL_TARGETS,
  ...[
    ['codex', '.codex/skills', 'Codex'],
    ['gemini', '.gemini/config/skills', 'Antigravity'],
    ['antigravity', '.gemini/antigravity/skills', 'Antigravity'],
  ].map(([id, relDir, agent]) => ({ id, relDir, key: '~/' + relDir, mode: 'mirror', agents: [agent] })),
];

export function globalTargetsFor(meta, name) {
  // Turned off covers the imported links too. Their ids stay recorded, so that `on` restores them.
  if (isSkillGlobalOff(meta, name)) return [];
  const ids = meta.skills[name]?.globalTargets;
  const category = isSkillGlobal(meta, name);
  return ALL_GLOBAL_TARGETS.filter((t) =>
    (category && GLOBAL_TARGETS.includes(t)) || (Array.isArray(ids) && ids.includes(t.id))
  );
}


export const EXIT_CODES = Object.freeze({
  OK: 0,
  USAGE: 1,
  PARTIAL: 2,
  NOT_FOUND: 3,
  FAILURE: 4,
});

export const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Names that pass SKILL_NAME_RE but must still be refused as skill names.
 *
 * - Object.prototype members (`constructor`, `toString`, `valueOf`, ...): skill names are used as
 *   keys of plain objects (.orca-skills.json `enabled`, meta.json `skills`). A skill called
 *   `toString` made `enabled[name]` return a function, so `list` failed in every workspace and the
 *   panel could not even show the skill to delete it (v1.0.0 review D6).
 * - Windows device names (CON, NUL, COM1, ...; also `CON.txt`): Win32 opens the device instead of
 *   a folder, so import/enable/sync break on Windows workspaces.
 * - A trailing `.`: Windows silently drops it, so `foo.` and `foo` would be the same folder.
 *
 * Keep in sync with plugin/src/skills.ts and scripts/sync-*.mjs.
 */
const OBJECT_PROTOTYPE_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype));
const WINDOWS_DEVICE_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function isReservedSkillName(name) {
  if (OBJECT_PROTOTYPE_KEYS.has(name)) return true;
  if (name.endsWith('.')) return true;
  return WINDOWS_DEVICE_NAME_RE.test(name.split('.')[0]);
}

export const NONCE_RE = /^[A-Za-z0-9._-]+$/;
