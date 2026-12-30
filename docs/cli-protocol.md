# `orca-skill` CLI & Plugin Protocol Specification

Version: `1.0.0`
Runtime: Node.js 20+ (ESM, zero third-party dependencies)
Source: `cli/src/` (bundled into `cli/orca-skill.mjs` via `node scripts/bundle-cli.mjs`; installed on server as `~/.orca-skill-library/bin/orca-skill`)

---

## 1. Overview & Configuration

`orca-skill` manages workspace-scoped links and mirrors (independent copies) from a shared server-side skill library into each AI coding agent's project-level skill folder.

### Environment Variables

| Variable | Used by | Meaning |
|---|---|---|
| `ORCA_SKILL_LIBRARY` | CLI, sync scripts | Override the library root (default `~/.orca-skill-library`). CLI flag `--library <path>` takes precedence. |
| `ORCA_SKILL_HOME` | CLI | Base home directory for the global targets (`~/.claude/skills`, `~/.codebuddy/skills`, `~/.agents/skills`); defaults to `os.homedir()`. Tests and isolated setups set this. |
| `ORCA_SKILL_LINK_MODE` | CLI | Set to `mirror` to force mirror mode for the normally symlinked targets (`.claude/skills`, `.codebuddy/skills` and their global counterparts) on Linux/macOS too. Windows always uses `mirror`. Intended for special platforms, development and testing. |
| `ORCA_SKILL_LOCK_TIMEOUT_MS` | CLI, sync scripts | How long a changing command waits for the library lock before it gives up with `LOCK_TIMEOUT` (default `10000`). |
| `ORCA_SKILL_LOCK_TOKEN` | set internally | Passed by a sync script that already holds the lock to the CLI processes it starts, so that they do not wait for their own parent. Do not set it yourself. |
| `ORCA_CLI_COMMAND` | Orca plugin worker | Local `orca` executable to use when the plugin's `Orca CLI path` setting is empty. A path containing `/` or `\` is used directly; otherwise it is looked up on `PATH`. |
| `ORCA_SKILL_SYNC_SERVER` | `scripts/sync-*.mjs` / `.ps1` | Default SSH target when `--server` / `-Server` is omitted. |

### Library Root
- Environment variable: `ORCA_SKILL_LIBRARY`
- Optional CLI override: `--library <path>`
- Default: `~/.orca-skill-library`
- Layout:
  - `<lib>/skills/<name>/SKILL.md` — canonical skill directories (never scanned directly by agents)
  - `<lib>/meta.json` — library-wide skill metadata (tags; see below)
  - `<lib>/workspaces.json` — registry of known workspace realpaths (see below)
  - `<lib>/.trash/<id>/` — recycle-bin entries moved here by `remove`, `import --replace`, `install --replace`, `trash restore --replace`, `--modified trash` and the sync scripts; `<id>` is `<name>-<YYYYMMDDTHHMMSSZ>` (with a short random hex suffix on collision; very long skill names are truncated so the id and sidecar stay under 255 bytes)
  - `<lib>/.trash/.meta/<id>.json` — optional metadata sidecar: `{ "version": 1, "id", "name", "trashedAt", "reason": "remove" | "replace" | "prune" | "modified-mirror", "from"?: { "workspace", "target", "path" }, "meta"?: <saved per-skill meta.json entry> }` (legacy entries without a sidecar are still listed/restored by deriving the name and timestamp from the id)
  - `<lib>/.downloads/<token>/` — GitHub downloads made by `install`, kept for at most one hour
  - `<lib>/.orca-skill.lock` — held while a command changes anything (see Library Lock)
  - `<lib>/bin/orca-skill` — installed executable (installed separately by `scripts/install-server.sh`)

### Library Lock
Records, `meta.json`, `workspaces.json` and git `info/exclude` are read, changed and written back, so two processes doing that at once would drop each other's updates. Every changing command therefore holds one lock per library, `<lib>/.orca-skill.lock` (JSON `{ pid, host, token, at }`, created with an exclusive open, which is atomic on Linux, macOS and Windows).

- **Take the lock**: `enable`, `disable`, `tags`, `import`, `import-local`, `ignore-local`, `clear-global`, `resync`, `install --from`, `doctor --fix`, `remove`, `global set|sync|resolve|skill`, `trash restore|delete|empty`, and the sync scripts while they change the library. A single lock means there is no lock order and no deadlock between locks; nested calls in one process share it.
- **Never wait for it**: `list`, `doctor`, `discover`, `global`, `trash list`, `remove --dry-run`, and `install <url>` (the download). `list` tries for at most 250 ms when it has to register a new workspace, and otherwise leaves that to a later call.
- **Timeout**: after `ORCA_SKILL_LOCK_TIMEOUT_MS` (10 s) the command fails with `LOCK_TIMEOUT` (exit `4`) and has changed nothing.
- **Left-over locks** are removed automatically when their process no longer exists on this host, when they are older than 10 minutes, or when their content stays unreadable for 10 seconds.
- If the library folder is missing or read-only, the lock file is created in the system temp folder instead, still one per library.

### Library Metadata (`<lib>/meta.json`)
```json
{
  "version": 1,
  "globalCategories": ["00 通用辅助"],
  "skills": {
    "alpha": {
      "tags": ["dev", "前端"]
    }
  }
}
```
- Written atomically via temp file + rename.
- Missing file means no tags (`[]` for every skill) and no global categories (`[]`).
- Missing `globalCategories` field defaults to `[]`. The `global` category flag is true when any tag is in `globalCategories`. Imported skills may also have per-skill `globalTargets`.
- `skills[name].globalOff: true` (since 1.3.4) turns one skill off globally: it wins over both `globalCategories` and `globalTargets`, which stay recorded. It is kept through `tags`, a reinstall or `import` over the skill, delete and restore from the trash, and `import-local`; replacing a skill from the trash keeps the current setting. The sync scripts leave the destination's setting alone unless `--sync-global` is given, then it follows the source.
- Unknown top-level keys and unknown per-skill keys are preserved on rewrite.

### Workspace Registry (`<lib>/workspaces.json`)
```json
{
  "version": 1,
  "workspaces": [
    "/abs/path/to/workspace-a",
    "/abs/path/to/workspace-b"
  ]
}
```
- Sorted, deduplicated absolute `realpath` entries, written atomically.
- Automatically updated by `enable`, `disable`, `doctor --fix`, and by `list` whenever `<workspace>/.orca-skills.json` already exists.
- Paths that no longer exist on disk are skipped and pruned on read (never modified during `remove --dry-run`).

### Workspace & Record File
- Flag: `--workspace <path>` (default: `process.cwd()`), resolved with `fs.realpathSync`.
- Per-workspace record (v2): `<workspace>/.orca-skills.json`:
  ```json
  {
    "version": 2,
    "enabled": {
      "alpha": ["claude", "antigravity", "codebuddy", "codex"],
      "beta": ["antigravity"]
    }
  }
  ```
  - Skill keys are sorted in ASCII/code-point order; each value is a normalized, deduplicated agent-id array in canonical order (`claude`, `antigravity`, `codebuddy`, `codex`). Skills with an empty agent set are omitted. In v2 records, keys in `enabled` that are not valid skill names (for example `../../etc/passwd` in a hand-edited or untrusted record) are ignored when reading.
  - **v1 backwards compatibility**: reading a v1 record `{ "version": 1, "enabled": ["alpha", "beta"] }` treats every listed skill as enabled for all four agents (`["claude", "antigravity", "codebuddy", "codex"]`), which matches existing v1 links (`.claude/skills`, `.agents/skills`, `.codebuddy/skills`) with zero link churn. Read-only commands (`list`, `doctor`) leave v1 files untouched on disk; the next mutating command (`enable`, `disable`, `remove`, `global sync` workspace cleanup) writes back v2 atomically.
  - Written atomically via a temporary sibling file + `rename`.

### Agent IDs & Directory Resolution (`dirsForAgents`)

Canonical agent order: `claude`, `antigravity`, `codebuddy`, `codex` (panel labels: `Claude`, `Antigravity`, `CodeBuddy`, `Codex`).

- **Normalization**: if `codex` is in the set, `antigravity` is automatically included (Antigravity reads `.agents/skills`, so it cannot be hidden from Antigravity when Codex is enabled). Deduplicated and sorted in canonical order.
- **Project dir mapping**:
  - `claude` → `.claude/skills`
  - `codebuddy` → `.codebuddy/skills`
  - `codex` → `.agents/skills`
  - `antigravity` → `.agents/skills` if `codex` is also in the set, otherwise `.agent/skills` (Antigravity-only)
- Exactly one of `.agents/skills` / `.agent/skills` holds a skill at any time so Antigravity never sees duplicates.
- **Shared folders**: when `.agents/skills` is the same physical folder as another folder the set uses (an Orca Bot: `.claude/skills` and `.agents/skills` both link to `<bot>/skills`), Antigravity already reads the skill there, so `.agent/skills` is not used (since 1.3.4). A second copy left by an older version is removed by the next `enable`, by `resync` (`list` counts it in `staleMirrors`) and by `doctor --fix`, only while it is unedited and the shared entry exists; an edited one is left alone.

### Target Skill Directories

#### Project-Level Targets (`TARGETS` in `cli/src/constants.mjs`)

| `id` | `dir` | `mode` | Agents |
|---|---|---|---|
| `claude` | `.claude/skills` | `symlink` | Claude Code |
| `agents` | `.agents/skills` | `mirror` | Codex, Antigravity |
| `agent` | `.agent/skills` | `mirror` | Antigravity |
| `codebuddy` | `.codebuddy/skills` | `symlink` | CodeBuddy |

#### Global (User-Level) Targets (`GLOBAL_TARGETS`)

Base home directory: `process.env.ORCA_SKILL_HOME || os.homedir()` (tests MUST set `ORCA_SKILL_HOME` to a temp dir).

| `id` | Key | Path | `mode` | Agents |
|---|---|---|---|---|
| `claude` | `~/.claude/skills` | `<home>/.claude/skills` | `symlink` | Claude Code |
| `codebuddy` | `~/.codebuddy/skills` | `<home>/.codebuddy/skills` | `symlink` | CodeBuddy |
| `agents` | `~/.agents/skills` | `<home>/.agents/skills` | `mirror` | Codex, Antigravity |

Local imports also support private mirror targets `codex` (`~/.codex/skills`), `gemini` (`~/.gemini/config/skills`) and `antigravity` (`~/.gemini/antigravity/skills`, legacy). [Google Antigravity documents both global paths](https://antigravity.google/docs/skills/). Categories keep the three targets above.

> Safety: global directories may already contain entries managed by Orca (`orca-cli`, `orca-computer-use`, `orchestration`) or user-installed skills. `orca-skill` leaves foreign entries untouched unless explicitly selected for local import (ownership = symlink resolving into `<lib>/skills/`, or mirror directory carrying our valid `.orca-skill-managed.json` marker pointing into `<lib>/skills/`).

#### Link Modes: `symlink` vs `mirror`
- **`symlink`** (`.claude/skills`, `.codebuddy/skills`): creates a directory symlink `<workspace>/<dir>/<name>` whose absolute target is `<lib>/skills/<name>`. **These folders are not isolated**: a file edited through the link *is* the library file, so the edit reaches every workspace and global folder that uses the skill (mirrors follow on the next resync).
- **`mirror`** (`.agents/skills`, required because Antigravity ignores symlinked skill directories and symlinked `SKILL.md` files): creates a real directory `<workspace>/<dir>/<name>/` reproducing the library skill tree:
  - Real subdirectories matching the library skill.
  - Every regular file is an **independent copy** (preserving permissions), never a hard link. An edit in a mirror stays in that one place: it changes neither the library nor any other workspace. (File systems with copy-on-write clones still share disk blocks until one side changes.) A top-level or nested `.git` is never copied.
  - Relative symlinks inside the library skill (staying within the skill directory) are reproduced as the same relative symlinks.
  - Re-syncing builds the new mirror in a hidden temp sibling directory (`.<name>.orca-skill-tmp-<rand>` inside the target folder) and swaps it into place via rename so agents never observe half-built directories.
  - **Ownership marker**: `<workspace>/<dir>/<name>/.orca-skill-managed.json` (written atomically; ignored by agents as a dotfile):
    ```json
    {
      "managedBy": "orca-skill",
      "version": 1,
      "skill": "<name>",
      "library": "/abs/path/to/library/skills/<name>",
      "files": {
        "SKILL.md": { "size": 128, "mtimeMs": 1734567890000, "libMtimeMs": 1734567880000, "sha256": "<64-hex>", "hardlink": false },
        "GUIDE.md": { "size": 13, "sha256": "<64-hex>", "hardlink": false, "symlink": "docs/guide.md" }
      }
    }
    ```
  - **Safe removal & automatic freshness**: a mirror is ours and unmodified when its marker belongs to this skill and library AND every file still matches the hash recorded in the marker (or the current library bytes), with no extra user files or folders. Such a mirror may be rebuilt or removed. Anything else counts as a user edit and is protected (`status: "conflict"`, `detail: "mirror modified by user"`, `userModified: true`). When a skill in the library changes, refreshing the panel syncs its stale mirrors across all registered workspaces and global directories; edited copies are never overwritten. Deletion never follows symlinks outside the folder.
  - **Files open in another program** (Windows): a mirror is removed or replaced by first renaming the whole folder to `.<name>.orca-skill-old-<12 hex>` next to it, then deleting that. While a file inside is open the rename fails as a whole, so the mirror stays complete and managed and the command reports `FILE_IN_USE`. The other target folders are still handled; the project record then lists only the agents whose folder still has the skill, and running the same command again finishes the job. If only the deletion after the rename is interrupted, the command succeeds: the hidden folder is neither a skill nor a conflict, is listed in git's exclude block, and is deleted by the next command that takes the library lock (including `doctor --fix`). That clean-up requires both the name pattern and a valid marker for that skill and this library (or an empty folder). Trash entries are deleted the same way (`.trash/.orca-skill-deleted-<12 hex>`).
  - **Half-removed folders of older versions** (up to v1.2.1) have no marker any more. When an unmarked folder holds nothing but files identical to the library, `detail` says that it may be such a leftover and how to solve it, and `possibleLeftover: true` is set. It is never deleted automatically: a copy the user keeps on purpose can look the same.
  - **Migration of hard-linked mirrors** (v1.2.1 and older, `hardlink: true` in the marker): a mirror that still shares files with the library reports `status: "broken"` (`detail: "mirror shares files with the library"`) and is replaced with independent copies by the next panel refresh, `resync`, `enable` or `doctor --fix`. If an old mirror file no longer matches the marker, the library or a copy kept in `.trash/`, it cannot be told apart from a user edit and is protected as one. Whether two paths are the same file is decided with BigInt `dev`/`ino` (NTFS ids do not fit in a Number) **and** by comparing the contents.
  - **Ignored tool-generated entries**: `__pycache__/` directories, files ending in `.pyc` or `.pyo`, and `.DS_Store`, `Thumbs.db`, `desktop.ini` (case-insensitive) are never copied from the library into a mirror and are ignored when validating a mirror, so running a skill's scripts does not count as a user modification. Removing a mirror still deletes the whole folder including these entries.
  - **Legacy symlink migration**: an older symlink at `.agents/skills/<name>` pointing to `<lib>/skills/<name>` counts as ours; `list` reports `status: "broken"` (`detail: "legacy symlink, needs mirror"`), `enable` and `doctor --fix` replace it with a mirror, and `disable` unlinks it cleanly.

#### Target Folder Aliases
If two project target folders resolve to the same physical directory (for example `.agents/skills` is a symlink to `.claude/skills`, a common way to share skills), only the **primary** folder is managed: the member that is a real directory (not a symlink), or the first one in `TARGETS` order if all are symlinks. The other folder is never created, migrated or removed through; its entries report the primary folder's status and `enable`/`disable` results use `action: "shared"` for it.

**A shared folder holds mirrors.** If any member of such a group is a mirror target (`.agents/skills`, `.agent/skills`; with `ORCA_SKILL_LINK_MODE=mirror` and on Windows every target is), the entries in that physical folder are mirrors as well, whatever the `mode` of the primary target says (Orca's bot folders: `.claude/skills` and `.agents/skills` are both symlinks to `<bot>/skills`; Antigravity does not recognise a skill that is itself a symlink, but does recognise a real skill folder behind a symlinked parent). `list`/`doctor`/`enable` report `mode: "mirror"` for such a folder; the `targets` table keeps the static default modes. The same rule applies to the user-level global folders, which are then handled once per physical entry. Folders that are not shared behave exactly as before.
  - **Migration**: a symlink to `<lib>/skills/<name>` that is *recorded* (in `.orca-skills.json`, or by a global category / explicit `globalTargets`) counts as a legacy symlink there: `list` reports `status: "broken"` (`detail: "legacy symlink, needs mirror"`), `doctor` reports a fixable `BROKEN_LINK`, and `enable`, `resync` and `doctor --fix` (also global sync) replace it with a mirror; `disable` unlinks it cleanly. A recorded one is also counted by `list`'s `staleMirrors`, so the panel's automatic `resync --stale` migrates it without a manual step (a symlink in a shared folder is only ever looked at when the record says that folder is in use).
  - **Not ours**: a symlink into the library in a shared mirror folder that the record does not use for that skill (a symlink made by hand, even into the library) is never changed or reported by `doctor`, is kept when `enable` switches the skill to other agents, and global clean-up leaves it alone; so is a real skill folder that came with the folder. A recorded old symlink is still removed when the agents are switched. An explicit `enable <name>` for a folder in use takes a symlink over, and an explicit `disable <name>` removes it, as before. Folders that are not shared behave as before.
  - **The alias folder reports the primary folder's state**: `status`, `detail`, `userModified` and `possibleLeftover` are the primary folder's, `aliasOf` names that folder, and `owned` stays `false`. `enable`/`disable` report it after their changes (`action: "shared"`).
  - The entry is also looked for through the primary folder when only the alias folder's agents are on (for example only Codex), so `doctor` no longer reports it as unrecorded and `resync --stale` keeps it fresh.

### Git Local Exclude
When `<workspace>` is inside a git work tree (`git rev-parse --is-inside-work-tree === "true"`), `enable`, `disable`, `doctor --fix`, and workspace cleanup by `remove`/`global sync` regenerate a managed block inside the file returned by `git rev-parse --git-path info/exclude` (works for both standard checkouts and linked worktrees created via `git worktree add`):

```gitignore
# >>> orca-skill (managed)
/.orca-skills.json
/.agent/skills/beta
/.agents/skills/alpha
/.claude/skills/alpha
/.codebuddy/skills/alpha
# <<< orca-skill (managed)
```

- Existing user lines before/after the markers are preserved verbatim.
- Only paths owned by `orca-skill` (managed symlinks, managed mirror directories, and `.orca-skills.json`) are listed; conflicted user directories/files are never excluded. Note that `/.agents/skills/<name>` matches both a symlink and a mirror directory in git's exclude rules.
- If `<workspace>` is a subdirectory of a git repository, entries are prefixed relative to the git toplevel (e.g. `/packages/app/.orca-skills.json`).
- Linked worktrees of one repository share a single `info/exclude` file while patterns are relative to each worktree's root. When rebuilding the managed block, entries from the previous block that are still used by another worktree (`git worktree list --porcelain` and a check of that worktree's managed entries) are kept, so enabling or disabling a skill in one worktree does not drop another worktree's ignores.
- `.gitignore` is **never** created or modified.
- Non-git workspaces skip this step silently (`gitExclude.updated === false`).

---

## 2. Commands & Flags

### Global Flags
May appear before or after the subcommand (`--flag value` or `--flag=value`):

| Flag | Description |
|---|---|
| `--workspace <path>` | Workspace directory (default: current working directory) |
| `--library <path>` | Override `ORCA_SKILL_LIBRARY` |
| `--json` | Emit one JSON object on stdout (mutually exclusive with `--frame`) |
| `--frame <nonce>` | Emit base64-framed JSON for PTY/terminal parsing (mutually exclusive with `--json`) |
| `--gzip` | With `--frame`: gzip the JSON before base64 encoding (about 6x fewer lines). The decoded body then starts with the gzip magic bytes `1f 8b`, which plain JSON never does, so a reader can accept both |
| `-h`, `--help` | Print usage text (human mode) |
| `-v`, `--version` | Print CLI version (human mode) |

Use `--` to stop flag parsing before positional arguments.

### Skill Name Rules
Every `<name>` must match `^[A-Za-z0-9][A-Za-z0-9._-]*$`, be at most 255 characters, and contain no `/`, `\`, or `..`. In addition, reserved names are refused with `INVALID_NAME`:
- any `Object.prototype` member (`toString`, `constructor`, `valueOf`, ...);
- Windows device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, case-insensitive), including names with an extension such as `CON.txt` (the part before the first `.` is checked);
- any name ending with `.`.

`list` silently skips library directories whose names fail these rules.

### Subcommands

#### `list`
```sh
orca-skill list [--workspace <path>] [--json | --frame <nonce>]
```
Lists every valid skill in `<lib>/skills/<name>/` (containing `SKILL.md`; directories whose names fail the skill-name rules, including reserved names, are skipped) with parsed YAML frontmatter `name`/`description` (missing or malformed frontmatter is tolerated), `tags` from `<lib>/meta.json` (`[]` if none), optional `source` (`{ type, repo }` when `<lib>/meta.json` recorded an install source), `fileCount` (recursive regular file count inside the library skill dir without following symlinks), enabled state per `.orca-skills.json`, and per-target link status. Also lists enabled record entries whose skill is no longer present in the library (`missingFromLibrary`), `staleMirrors` (sorted skill names that have at least one stale — out-of-date, missing-files or still hard-linked — owned mirror across registered workspaces or active global targets, or a recorded 1.3.0 symlink in a shared mirror folder that has to become a mirror; omitted by older CLIs), and `trashCount` (number of directories in `<lib>/.trash/` whose names are valid trash ids). Mirror checks compare the file list, sizes and mtimes first and only hash files when suspicious. If `<workspace>/.orca-skills.json` already exists, registers `<workspace>` in `<lib>/workspaces.json`. When the panel receives non-empty `staleMirrors`, it automatically runs `resync --stale` in the background and silently reloads `list`.

#### Local discovery and import

- `list.canDiscover` signals support. `discover --workspace <path> --json` returns `skills[]` grouped by directory name across global and workspace targets. Each row contains `name`, `revision`, `description`, `sources[]` (scope, target, folder, path, agents, description, modified and optional hash/ignored), `differs`, `ignored`, `libraryStatus` (missing/same/different), optional `libraryHash` and `blocked` (category/marker/invalid/orca/global-off). A source may carry `botOwn: true` (since 1.3.5, see below). Hidden folders, dangling links, library contents and owned mirrors are skipped. External links sharing a real path form one source with the union of agents and per-folder `placements`. Import replaces those links, retaining an external referent outside the scanned folders. Orca's own skills are blocked by installation manifest name, with a built-in fallback on standalone hosts.
- Pass one JSON argument per selection after `--`, for example `import-local --workspace <path> --json -- '{"name":"pdf","revision":"<from discover>","main":0}'`. Sources are newest first. The optional zero-based `main` selects the library version. The CLI rescans and verifies each selection. It stages the chosen tree, moves originals and any replaced library version to trash, enables the original agents, and rolls back on error. Per-name `results[]` contain `name`, `ok` and successful `trashed` paths. An identical copy covered by a global category is redundant. A different copy is blocked until the library version changes. For a skill that is turned off globally (`globalOff`, since 1.3.4), a source that a global folder reaches, directly or through a link, carries `blocked: "global-off"`: it is never moved, `main` cannot name it, and a row with no other source is `blocked: "global-off"`. Its other sources import as usual.
- **A Bot's own skills** (since 1.3.5): the workspace is an Orca Bot when its `bot.json` has a string `id` and `agent` (Orca writes that file), `<bot>/skills` is a real folder, and both `.claude/skills` and `.agents/skills` link to it. All of this is required, so a project that only links the two folders together is not one. A source stored directly in `<bot>/skills` and reached by no global folder carries `botOwn: true`. The panel raises no import banner for such sources and leaves them out of "ignore all"; they are still listed under **＋ → Import local skills**, marked, unticked, and can be imported. A row with other sources too is prompted about according to those. A symlink in `<bot>/skills` that leads elsewhere is not the Bot's own. An older CLI sends no mark, and every source prompts as before. (Two layouts are not recognised and prompt as before: a Windows Bot whose agent is Antigravity gets copies in `.agents/skills` instead of a link, and a Bot whose `.claude/skills` was already a real folder gets one link per skill.)
- `ignore-local` uses the same selection with optional `"undo":true`. Host metadata `ignoredLocal` maps source paths to SHA-256 content hashes. Ignored copies stay in place. When a row has other sources, `botOwn` ones are not ignored with them (since 1.3.5).
- `meta.json` stores exact imported target IDs in `skills[name].globalTargets`. The list returns effective `globalTargets[]` with `id`, `agents` and `explicit`. The `global` boolean still denotes category coverage. `clear-global --json -- '{"name":"pdf","target":"all"}'` removes explicit coverage only (or pass one target ID). Global sync and doctor reconcile the union. Explicit targets alone never disable workspace controls.
- The panel calls `skills.discover` and `skills.local` (action, choices, workspaceId) on the workspace host.

#### Copies the user edited: `--modified trash|keep`
A mirror whose content was changed by hand (`status: "conflict"`, `userModified: true`) is never discarded, overwritten or silently forgotten. Commands that would have to remove it stop with `MIRROR_MODIFIED` (`remove`: `REMOVE_BLOCKED`) until the caller passes one of two choices:

- `--modified trash` moves the edited folder to `<lib>/.trash/<id>/` (`reason: "modified-mirror"`, `from` = where it was) and then does what was asked. `trash restore` puts it into the library.
- `--modified keep` leaves the folder in place and removes only our marker. It becomes the project's own: agents still read it, and it is no longer managed, resynced, or in the way of `remove`.

Valid with `enable`, `disable`, `remove`, `doctor --fix`, `global resolve` and `global skill <name> off`; anything else is a `USAGE_ERROR`. It only affects edited copies; foreign entries stay untouched as always.

A third value, **`--modified restore`** (since 1.3.5; `list` advertises it with `canRestore: true`), is `trash` with the library version put back in the same place. It is valid only with `enable` without `--agents` and with `global resolve`, and only touches copies that are in use:

- `enable <name...> --modified restore` restores the edited copies in the folders of the agents the record has on. No agent is switched, the record is not rewritten, and an edited copy left in a folder whose agent is off stays where it is. (An edited second copy in `.agent/skills` of a shared-folder workspace, made before 1.3.4, is only moved to the recycle bin.) For a skill that is off, nothing happens.
- `global resolve <name> --modified restore` restores the edited copies in the folders the skill is global in, and runs no sync.
- The new copy is built completely before the edited one is moved, so a failure leaves the edited copy in place. `settled` lists what reached the recycle bin, also when `ok` is `false`.

#### `enable <name...> [--agents <a,b,...>] [--modified trash|keep|restore]`
```sh
orca-skill enable <name...> [--agents claude,antigravity,codebuddy,codex] [--modified trash|keep|restore] [--workspace <path>] [--json | --frame <nonce>]
```
Sets the **exact** agent set for each `<name>` (default: all four agents for backwards compatibility). Validates `--agents` (must be a non-empty comma-separated list of valid agent IDs; use `disable` to remove all agents) and normalizes it (adding `antigravity` whenever `codex` is included).
- If `<name>` belongs to a global category (`meta.globalCategories`), reports per-skill error `SKILL_IS_GLOBAL` (exit code `2`) without modifying links/record for that skill; other skills in the same invocation still proceed.
- Reconciles links across all 4 project target directories:
  - Desired directories (per `dirsForAgents`): creates missing symlinks/mirrors, leaves up-to-date ones `unchanged`, re-syncs broken owned mirrors / migrates legacy symlinks, and reports `LINK_CONFLICT` without touching foreign/unmanaged entries or user-modified mirrors.
  - Non-desired directories: removes **our** owned symlinks/unmodified mirrors (e.g. moving `.agent/skills/<name>` → `.agents/skills/<name>` when adding `codex`), asks about user-modified mirrors, and ignores unmanaged foreign entries (`action: "unchanged"`).
  - A user-modified mirror in a non-desired directory without `--modified`: reports `MIRROR_MODIFIED` (exit `2`), leaves the folder, still adds newly requested agents, and keeps the previously enabled agents in the record, so the record never says "off" for a folder that still has files in it. `--modified` never applies to a directory that stays desired.
  - Aliased target folders (same physical folder as another target, e.g. `.agents/skills -> .claude/skills`) are managed only through the primary folder and report `action: "shared"`; see "Target Folder Aliases".
  - **The record follows the disk** (since 1.3.4): an agent whose folder could not be written is not recorded, so `results[].enabled` / `agents` and `record` show only what worked (`errors` says what did not). If `.orca-skills.json` itself cannot be written, the links this command made or removed are put back and `results` / `record` report the previous state (`disable` behaves the same). A stranger's file or folder of the same name is not such a failure: the agent stays chosen and `LINK_CONFLICT` reports it.

Updates `.orca-skills.json` (written as v2), registers the workspace in `<lib>/workspaces.json`, and updates git `info/exclude`. Idempotent.

#### `disable <name...> [--modified trash|keep]`
```sh
orca-skill disable <name...> [--modified trash|keep] [--workspace <path>] [--json | --frame <nonce>]
```
Sets the agent set to `[]`: removes **only** symlinks whose target resolves to `<lib>/skills/<name>` (including legacy/dangling library symlinks) and **unmodified** managed mirror directories across all 4 project directories (`.claude/skills`, `.agents/skills`, `.agent/skills`, `.codebuddy/skills`). Leaves unmanaged real directories, regular files, and foreign symlinks untouched and reports them as `skipped_conflict` (`LINK_CONFLICT`). If any project directory holds a user-modified mirror and `--modified` is not given, **nothing** is changed for that skill: every link and the record stay as they were, `enabled` keeps its previous value, and each edited copy is reported as `MIRROR_MODIFIED` (exit `2`); other skills in the same call still proceed. Otherwise drops `<name>` from `.orca-skills.json` and updates git `info/exclude`. Never deletes anything inside `<lib>`. Idempotent.

#### `global` / `global set <category> on|off` / `global sync` / `global resolve <name>` / `global skill <name> off|on`
```sh
orca-skill global [--json | --frame <nonce>]
orca-skill global set <category> on|off [--json | --frame <nonce>]
orca-skill global sync [--json | --frame <nonce>]
orca-skill global resolve <name> --modified trash|keep|restore [--json | --frame <nonce>]
orca-skill global skill <name> off|on [--modified trash|keep] [--json | --frame <nonce>]
```
- `global` — inspects global categories and global link status for every global skill across `~/.claude/skills`, `~/.codebuddy/skills`, and `~/.agents/skills`, plus any foreign same-name `conflicts`.
- `global set <category> on|off` — validates `<category>` with the same rules as `tags` (non-empty, 1–32 Unicode code points, no commas or control chars; else `INVALID_TAG`), updates `meta.json`'s `globalCategories` (preserving `skills` and unknown keys), and immediately runs `global sync`.
- `global sync` — reconciles global directories against the desired global skills (category coverage plus explicit targets):
  1. Ensures imported targets and, for category coverage, links/mirrors in `~/.claude/skills` (symlink), `~/.codebuddy/skills` (symlink), and `~/.agents/skills` (mirror). Skips and reports `conflicts` (`LINK_CONFLICT`, exit `2`) if an unmanaged same-name entry exists.
  2. Removes **only our own** global entries (symlinks into `<lib>/skills/` or unmodified mirror dirs with our marker) that are no longer desired; never touches foreign entries (including Orca's `orca-cli`, `orca-computer-use`, `orchestration`).
  3. For every existing workspace in `<lib>/workspaces.json` (plus any extra workspace supplied by `doctor --fix`), removes project-level enablement (owned links/mirrors in all 4 project dirs + `.orca-skills.json` entry + git `info/exclude` refresh) for skills in global categories and reports them in `workspacesCleaned`. Only skills whose global entries are actually linked in **all three** global directories are cleaned — if any global folder has a conflicting foreign entry, the workspace enablement is kept. A workspace whose real path equals the home directory is skipped, because its project target folders are the global folders themselves.

- `global resolve <name> --modified trash|keep` — settles the user-modified copies of one skill in the global directories (what `disable --modified` does inside a workspace), then runs `global sync`. After `trash`, a skill that is still global gets a fresh copy; after `keep`, the folder is a foreign entry. Returns `settled`, `linked` and `removed`. `--modified` is required.
- `global skill <name> off|on` (since 1.3.4) — turns one skill off globally while its categories and the other skills in them stay as they are, or back on. `<name>` must be in the library (`SKILL_NOT_FOUND`, exit `3`).
  - `off` removes this skill's managed links and mirrors from every global folder, including the imported (`globalTargets`) ones; foreign same-name folders are not touched. The skill can then be enabled per workspace like any other. An edited global copy stops the command before anything changes (`MIRROR_MODIFIED`, one per folder) unless `--modified trash|keep` is given. If a copy cannot be removed, the setting is taken back and the removed ones are restored, so `off` in the result is `false`.
  - `on` clears the setting, restores the links the categories and `globalTargets` call for, and removes this skill's now redundant copies from registered workspaces (`workspacesCleaned`). `--modified` is a `USAGE_ERROR`.
  - Returns `name`, `off` (what `meta.json` says afterwards), `settled`, `linked`, `removed`, `conflicts`, `workspacesCleaned`.
  - `list` advertises the command with `canGlobalOff: true` (the panel hides its button without it) and marks skills that are turned off with `globalOff: true`; their `global` is `false` and `globalTargets` is empty.

#### `import <path> [--name <name>] [--replace]`
```sh
orca-skill import <path> [--name <name>] [--replace] [--json | --frame <nonce>]
```
Copies a skill folder (must contain `SKILL.md`) into `<lib>/skills/<name>` (defaults `<name>` to `basename(<path>)`).
- Refuses if `<lib>/skills/<name>` already exists unless `--replace` is given.
- With `--replace`, copies into a staging directory first, moves the previous copy to `<lib>/.trash/<name>-<YYYYMMDDTHHMMSSZ>` (with a `.trash/.meta/<id>.json` sidecar preserving its tags/source, `reason: "replace"`), then atomically renames the staged copy into place. After replacing, rebuilds mirrors in every registered workspace that enables the skill and re-runs `global sync` if the skill is global; any resync errors are reported in `errors`.
- `.git` (a directory, or the file a worktree or submodule has) is left out at every level: it is not copied and counts towards neither `fileCount`, `totalBytes` nor the limits.
- Safety checks (performed before writing):
  - Refuses any symlink (live or dangling) that resolves outside the source directory (`SYMLINK_ESCAPE`).
  - Preserves internal symlinks as relative symlinks without recursing into them.
  - Refuses more than `2000` files (`IMPORT_TOO_MANY_FILES`) or more than `50 MiB` (`52,428,800` bytes, `IMPORT_TOO_LARGE`).

#### `install <github-url>` / `install --from <token> [--replace] -- <name...>`
```sh
orca-skill install <github-url> [--json | --frame <nonce>]
orca-skill install --from <token> [--replace] [--json | --frame <nonce>] -- <name...>
```
Installs skills from a **public** GitHub repository in two steps, so a caller can show what a repository holds first.
- Accepted links: `https://github.com/<owner>/<repo>[.git]`, `…/tree/<ref>[/<path>]`, `…/blob/<ref>/<path>/<file>` (names the folder holding the file); the scheme may be left out. The first segment after `tree`/`blob` is taken as the ref. If GitHub has no such ref, the longest run of segments that names an existing branch or tag is used instead (looked up with `git ls-remote`), so branches such as `feature/x` work with or without a path behind them; if none matches, `REF_NOT_FOUND` says so. A commit must be the full 40-character hash. Path segments are split on `/` and then URL-decoded; a decoded segment containing `/`, `\`, `..`, `.`, or control characters is rejected (`INVALID_URL`). After cloning, the folder to scan must resolve inside the downloaded checkout (including after resolving symlinks), otherwise the install fails with `PATH_NOT_FOUND`.
- Step 1 (`install <url>`) shallow-clones the repository with `git` (only the folder in the link, if one is given; never prompts for or uses credentials; 120 s limit) into `<lib>/.downloads/<token>/`, then lists every folder under the link's folder that holds a `SKILL.md` (a skill folder below the scanned folder is not searched further; `.git` and `node_modules` are skipped; at most 200, `truncated: true` beyond). A candidate's name is its frontmatter `name` when that is a valid skill name, else the folder name (the repository name for a root `SKILL.md`). Each candidate reports `exists` (already in the library) and `problem` (an `errors[]`-shaped object when it cannot be installed: `INVALID_NAME`, `DUPLICATE_NAME`, or an `import` safety-check code). No candidates is not an error: `ok: true`, `candidates: []`, `token: null`.
- **Line endings**: files are installed as the repository stores them. The user's `core.autocrlf` and `core.eol` are ignored, so scripts keep LF on Windows; a repository's own `eol=crlf` attribute is respected. Skills that are already installed are not rewritten.
- **Root skills**: when the scanned folder itself holds a `SKILL.md`, it is one candidate and the skills below it are listed as well, each installable on its own. Installing the root skill copies its whole folder except `.git`, so the nested skills come along as plain files of the root skill; they do not become library skills unless they are selected too.
- Step 2 (`install --from <token> -- <name...>`) imports each named candidate with the same rules and safety checks as `import` (`--replace` as there), records `meta.json` `skills.<name>.source = { "type": "github", "repo", "ref", "path", "commit", "url", "installedAt" }` (other keys such as `tags` are kept), and for a replaced skill rebuilds its mirrors in every registered workspace that enables it and in the global dirs when it is global. The download is deleted afterwards whatever the outcome; downloads older than one hour are pruned by every `install` call.
- Exit codes: `0` all installed; `2` some installed, some failed (or the source could not be recorded); `4` none installed.

#### `doctor [--fix [--modified trash|keep]]`
```sh
orca-skill doctor [--fix [--modified trash|keep]] [--workspace <path>] [--json | --frame <nonce>]
```
Checks both workspace integrity (per-agent v2 record across all 4 project dirs) and global integrity (across all 3 global dirs):
- Missing links/mirrors for enabled project skills or desired global skills (`missing_link`)
- Broken library symlinks, outdated/incomplete mirrors, or legacy symlinks on mirror targets (including a folder shared with a mirror target, see Target Folder Aliases) (`broken_link`)
- Conflicts on enabled project skills, desired global skills, or unrecorded user-modified mirrors (`conflict`)
- Managed library symlinks/mirrors present on disk but not enabled for that target or no longer in any global category (`unrecorded_link`)
- Record entries missing from the library (`missing_from_library`)
- Global issues carry `"scope": "global"` and `"target": "~/.claude/skills" | "~/.codebuddy/skills" | "~/.agents/skills"`. Foreign global entries (e.g. Orca built-ins) are never flagged or touched.

With `--fix`, runs `global sync` first, then creates missing project links/mirrors, re-syncs outdated mirrors / migrates legacy symlinks for valid enabled skills, and removes unmodified unrecorded/broken library symlinks or mirrors; **never** modifies conflicts (real dirs/files, user-modified mirrors, or foreign symlinks). Issues for user-modified mirrors carry `userModified: true`; with `--modified trash|keep`, `--fix` first settles every one of them in this workspace (which also disables that skill here) and in the global directories, and reports them in `fixed` as `trashed_modified` / `kept_modified`. It never deletes user project-local skills. Regenerates git `info/exclude` and registers `<workspace>` in `<lib>/workspaces.json`.

#### `tags <name> [--] [tag...]`
```sh
orca-skill tags <name> [--] [tag...] [--json | --frame <nonce>]
```
Sets `<name>`'s tags in `<lib>/meta.json` to exactly the given list (passing no tags clears them), then automatically runs `global sync` so skills entering or leaving a global category are synced immediately. `LINK_CONFLICT`s that the sync reports for *other* skills (for example one that rewrote its own global mirror) do not fail this command: they stay listed in `globalSync.conflicts` and are left out of `errors`. `<name>` must exist in the library (`SKILL_NOT_FOUND` otherwise).
- Tag normalization & validation rules:
  - Reject any tag containing control characters (`U+0000`–`U+001F`, `U+007F`–`U+009F`, including `\n`, `\r`, `\t`) or `,` (comma).
  - Trim leading/trailing spaces and drop empty entries.
  - Deduplicate case-sensitively, preserving first-occurrence order.
  - Each tag must be `1–32` Unicode code points (`Array.from(tag).length`, Chinese/Unicode allowed).
  - At most `20` tags per skill.
  - Any violation returns `INVALID_TAG` (exit code `1`) and writes nothing to `meta.json`.

#### `remove <name> [--dry-run] [--modified trash|keep]`
```sh
orca-skill remove <name> [--dry-run] [--modified trash|keep] [--workspace <path>] [--json | --frame <nonce>]
```
Safely removes a skill from all known workspaces and global directories, moves its library directory to `<lib>/.trash/<name>-<YYYYMMDDTHHMMSSZ>` (rename; never `rm`) with a `.trash/.meta/<id>.json` sidecar preserving its tags/source (`reason: "remove"`), deletes its entry from `<lib>/meta.json`, and runs `global sync` afterwards. `LINK_CONFLICT`s that the sync reports for *other* skills (for example one that rewrote its own global mirror) do not fail this command: they stay listed in `globalSync.conflicts` and are left out of `errors`. So once `trashedTo` is set, `ok` is `true` unless a real error (e.g. `IO_ERROR`) happened.
- **Affected workspaces**: `<lib>/workspaces.json` ∪ current `--workspace` (deduplicated, sorted).
- A skill is `present: true` in an existing workspace if `.orca-skills.json` lists `<name>` OR any target directory contains an entry we own for `<name>` (a symlink pointing to `<lib>/skills/<name>` or a mirror directory with our `.orca-skill-managed.json` marker).
- **Early validation and preflight**: before touching anything, `remove` validates the skill name, checks the skill exists, validates `<lib>/meta.json` (malformed or invalid schema fails with `INVALID_META`, read failure with `IO_ERROR`), and reads the workspace registry. It then performs a **read-only preflight over every affected workspace and global target directory**: any blocker (e.g. `mirror modified by user`, corrupt/unreadable `.orca-skills.json`, I/O error) returns `ok: false`, `trashedTo: null`, `errors: [{ code: "REMOVE_BLOCKED", ... }]` (exit code `4`) and **nothing is changed anywhere** (workspaces, global dirs, library, `meta.json`, or `workspaces.json` pruning).
- **`--dry-run`**: makes no filesystem changes and reports per-workspace actions (`would_disable`, `not_present`, `missing`, or `error` if a blocker such as `mirror modified by user` is detected in a workspace or global dir). If a blocker is detected, it returns the same `REMOVE_BLOCKED` result as a real run.
- **Real run**: runs `disable <name>` logic in each present workspace, then deletes `<name>`'s owned global links/mirror across the 3 global directories **before** trashing `<lib>/skills/<name>`.
  - If an unexpected runtime error (e.g. I/O error while removing) still prevents cleanup, `remove` **stops before touching the library** and returns `REMOVE_BLOCKED`; entries already removed before the error remain removed and are reported in `workspaces[]`.
- **Edited copies**: `modified` lists every user-modified mirror in all affected workspaces and global directories, also with `--dry-run`. Without `--modified` they block the removal as described above. With it, each one is trashed or kept (listed in `settled`) and the removal goes through.
  - Unmanaged conflicts that are **not** ours (e.g. a user's real directory with the same name and no marker) do **not** block removal and are left untouched.

#### `trash [list]` / `trash restore [--replace] <id>` / `trash delete <id>` / `trash empty`
```sh
orca-skill trash [list] [--json | --frame <nonce>]
orca-skill trash restore [--replace] <id> [--json | --frame <nonce>]
orca-skill trash delete <id> [--json | --frame <nonce>]
orca-skill trash empty [--json | --frame <nonce>]
```
Operates on `<lib>/.trash/`. Entry ids must match the skill-name character rules (no `/`, `\`, `..`); an invalid id returns `INVALID_NAME` (exit `1`). A missing or invalid trash entry returns `TRASH_NOT_FOUND` (exit `3`). `--replace` is only valid with `trash restore`.
- `trash [list]`: lists valid trash entry directories sorted by `trashedAt` descending, including `id`, `name`, `displayName`, `description` (from `SKILL.md` frontmatter when readable), `trashedAt`, `reason`, `tags` (from the sidecar), `fileCount`, and `existsInLibrary`. An edited copy moved here by `--modified trash` also has `from` (the folder it was in); `restorable: false` marks one without a `SKILL.md`, which cannot be restored into the library (`TRASH_NO_SKILL_MD`; its files stay in the trash folder).
- `trash restore [--replace] <id>`: validates `<lib>/meta.json` **before** moving the entry or deleting its sidecar (malformed/invalid schema fails with `INVALID_META`, read failure with `IO_ERROR`, nothing moved). Restores the directory to `<lib>/skills/<name>` (target name taken from the sidecar, or derived from the id for legacy entries). If the target already exists and `--replace` is not passed, returns `SKILL_EXISTS` (exit `4`). With `--replace`, the existing library copy is moved into `.trash/` with a new sidecar (`reason: "replace"`) and its `trashedPath` is reported. Saved tags/source from the restored entry's sidecar are written back to `meta.json` (legacy entries without a sidecar do not inherit the replaced skill's metadata). After restore, if an existing copy was replaced, mirrors in registered workspaces and global dirs are resynced; otherwise if the restored skill is global, `global sync` runs. Conflicts that sync reports for other skills are not added to `errors`. Returns `id`, `name`, `replaced`, `trashedPath`, `tags`.
- `trash delete <id>`: permanently removes one entry directory and its sidecar; returns `id` and `name`.
- `trash empty`: permanently removes every valid trash entry directory and cleans up orphaned sidecars; returns `deletedCount` and `deletedIds`.

#### `resync [--stale] [name...]`
```sh
orca-skill resync [--stale] [name...] [--workspace <path>] [--json | --frame <nonce>]
```
Rebuilds/repairs mirrors and links for the named skills (default: all valid library skills, or with `--stale` only skills with stale mirrors) in every registered workspace that enables them and in all active global targets (global categories and explicit `globalTargets`). Runs in two phases per skill: every workspace and global target is inspected before any mirror is rebuilt (mirrors from v1.2.1 and older may still share files with each other). With `--stale`, only stale mirrors (`mirror out of date` / `mirror missing files` / `mirror shares files with the library`) are rebuilt and `synced` lists only skills that had at least one mirror rebuilt (plus `"stale": true` in JSON output); user-modified mirrors are left untouched and reported as `LINK_CONFLICT`. `doctor --fix` also refreshes stale mirrors across all registered workspaces and global targets using the same two-phase helper. Invalid names return `INVALID_NAME` (exit `1`); names missing from the library report `SKILL_NOT_FOUND` (exit `3`). Also removes second copies in `.agent/skills` of shared-folder workspaces (see Directory Resolution); those names are listed in `synced` too. Returns `synced` and `errors`.

---

## 3. Output Modes & `--frame <nonce>` Protocol

### Human Mode (default)
Concise human-readable summary on stdout (fatal errors on stderr).

### JSON Mode (`--json`)
Single JSON document on stdout. Errors are included inside the JSON `errors` array.

### Framed Mode (`--frame <nonce>`)
Designed for the Orca plugin worker executing commands in a terminal (the remote execution path spawns a local `orca` subprocess that opens a terminal via `orca terminal create`/`read`), where terminal column wrapping (typically 80 columns) and shell prompts/echo would otherwise corrupt raw JSON. With `--gzip` the JSON body is gzipped before base64 encoding.

#### Rules
- `<nonce>` must match `^[A-Za-z0-9._-]+$`.
- Recommended nonce: 16–32 random hex/alphanumeric characters (e.g. `crypto.randomBytes(12).toString('hex')` = 24 chars), which keeps even the `BEGIN`/`END` marker lines under 45 characters.
- Nothing else is written to stdout **or stderr** in `--frame` mode; all errors (including usage errors) are placed inside the JSON payload.
- Output format:
  ```text
  ORCA-SKILL-BEGIN <nonce>
  eyJvayI6dHJ1ZSwiY29tbWFuZCI6Imxpc3QiLCJ3b3Jrc3BhY2UiOiIvdG1wL3dz
  Iiwi...
  ...==
  ORCA-SKILL-END <nonce> <exitCode>
  ```
- Every base64 payload line is **at most 64 characters** long (`<= 64`), guaranteeing no wrapping at 80-column terminals.
- The process exit code also equals `<exitCode>`.

#### Plugin Parsing Algorithm (TypeScript/JavaScript)
```ts
import { gunzipSync } from 'node:zlib';

function parseFramed(terminalText: string, nonce: string): { exitCode: number; payload: unknown } | null {
  // Normalize CRLF from PTY and strip ANSI escape sequences if any
  const clean = terminalText
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const lines = clean.split('\n');
  const beginMarker = `ORCA-SKILL-BEGIN ${nonce}`;
  const endPrefix = `ORCA-SKILL-END ${nonce} `;

  // Match whole lines to avoid matching the echoed command itself (`--frame <nonce>`)
  const beginIdx = lines.findIndex((l) => l.trim() === beginMarker);
  if (beginIdx === -1) return null;

  const endIdx = lines.findIndex((l, i) => i > beginIdx && l.trim().startsWith(endPrefix));
  if (endIdx === -1) return null; // Still running; keep polling

  const exitCode = Number.parseInt(lines[endIdx].trim().slice(endPrefix.length), 10);
  const b64 = lines
    .slice(beginIdx + 1, endIdx)
    .map((l) => l.trim())
    .filter((l) => /^[A-Za-z0-9+/]+={0,2}$/.test(l))
    .join('');

  const raw = Buffer.from(b64, 'base64');
  // `--gzip` replies start with the gzip magic bytes `1f 8b`; plain JSON never does.
  const jsonText = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8');
  return { exitCode, payload: JSON.parse(jsonText) };
}
```

---

## 4. Exact Shell Command for the Plugin Worker

The plugin worker runs on the user's desktop client and uses two execution paths depending on the focused workspace:

1. **Linux workspace, on a remote server or on this computer** (and other non-Windows targets; only Linux has been tested). `orca-skill` must be installed on the machine that holds the workspace: the worker spawns the local `orca` CLI (never a shell) and creates a short-lived terminal on the workspace host:
   - `orca terminal create [--environment <env>] --worktree <selector> --title skill-loadout --command '<shell command>' --json`
   - reads output with `orca terminal read [--environment <env>] --terminal <handle> --cursor <cursor> --limit 2000 --json` (the command appends a sentinel `printf '%s_%s:%d\n' OSK_DONE <nonce> $?` so completion and exit status are visible)
   - closes the tab with `orca terminal close [--environment <env>] --terminal <handle> --tab --json` (in the background; leftover finished `skill-loadout` (or pre-v1.1.0 `skill-sync`) tabs are swept occasionally).
   `--environment` is passed only for a paired remote server (resolved from the `Server environment` setting or the unique saved environment). The CLI is resolved from the `Orca CLI path` setting, then `ORCA_CLI_COMMAND`, then `PATH` (`orca-ide`/`orca` on Linux, `orca.exe`/`orca.cmd`/... on Windows), then the default Windows install location.
2. **Local Windows workspace**: the worker calls the plugin's own copy of `cli/orca-skill.mjs` (`plugin/cli/orca-skill.mjs`) directly with `--json` (no terminal tab, no shell). Quick commands (`list`, `enable`, `disable`, `tags`, `global`, `doctor`, `remove`, `trash`) run inside the worker process via the CLI's `runCliCaptured`; `install` and other slow commands run in a Node child process. The script is found at `<library>/bin/orca-skill.mjs` (or `orca-skill`), or in the plugin repository (`pluginRepoPath` setting, plugin module directory, `%USERPROFILE%\skill-loadout` / `~/skill-loadout`, with fallback to legacy `orca-skill-sync`; never `process.cwd()`). Node.js is resolved from `PATH`, common Windows install locations, or Orca's own executable with `ELECTRON_RUN_AS_NODE=1`.

Plugin worker request guards:
- Library-level requests (`skills.setTags`, `skills.setGlobalCategory`, `skills.remove`, `skills.doctor`, `skills.installScan`, `skills.install`, and all `skills.trash*`) carry the `workspaceId` shown in the panel; the worker refuses with `WORKSPACE_CHANGED` if the focused workspace differs.
- When `orca-skill` fails at the top level (no usable per-item result arrays), the worker returns only `error` and omits `result`; per-item failures may include `result` alongside `error`.
- Self-update (`plugin.checkUpdate` / `plugin.update`) runs local `git` in the plugin repository. The repository is located from the `Plugin repo path` setting, by walking up from the plugin module directory, then `%USERPROFILE%\skill-loadout` / `~/skill-loadout` (falling back to legacy `orca-skill-sync`); it never walks up from `process.cwd()`. The `origin` URL must match `skill-loadout` or `orca-skill-sync` (`plugin_repo_mismatch`), the current branch must not be detached and its upstream remote must be `origin` (`plugin_repo_upstream_mismatch`), and updates only fetch/pull from `origin` with `--ff-only` on the tracked remote branch. Local changes fail with `plugin_repo_dirty`; unpushed commits fail with `plugin_repo_diverged`; missing git or other git failures produce `git_not_found` / `git_failed`.

### POSIX Single-Quote Helper
Always single-quote every dynamic argument (`workspacePath`, skill names, etc.) to safely handle spaces, `$`, backticks, quotes, and newlines:

```ts
function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
```

### Command Template
Use `$HOME/.orca-skill-library/bin/orca-skill` by default. The `Server orca-skill path` setting defaults to that literal path (an empty setting also falls back to it); a leading `~/` or `$HOME/` is expanded by the shell, and any other path is single-quoted:

```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '<escaped-workspace-path>' --frame '<nonce>' --gzip <subcommand> [args...]
```

The plugin always adds `--gzip` to terminal commands. Local Windows invocations use the argv array `... --workspace <path> --json` instead (see above).

### Concrete Examples (Workspace Path Containing Spaces)

List skills in `/home/alice/orca/workspaces/my project`:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame 'f83a91c04d2e7b11a09c5e21' --gzip list
```

Enable a skill (all agents, or specific agent subset):
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame 'b20944ef8a117c3305e12d88' --gzip enable -- 'my-skill'
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame 'b20944ef8a117c3305e12d89' --gzip enable --agents 'antigravity' -- 'my-skill'
```

Manage global categories:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --frame 'a1b2c3d4e5f60718293a4b5c' --gzip global
"$HOME/.orca-skill-library/bin/orca-skill" --frame 'a1b2c3d4e5f60718293a4b5d' --gzip global set -- '00 通用辅助' 'on'
"$HOME/.orca-skill-library/bin/orca-skill" --frame 'a1b2c3d4e5f60718293a4b5e' --gzip global sync
```

Disable a skill:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame '7c4e1290aa5190fe3b2c8104' --gzip disable -- 'my-skill'
```

Decide about copies the user edited:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame '7c4e1290aa5190fe3b2c8105' --gzip disable --modified trash -- 'my-skill'
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame '7c4e1290aa5190fe3b2c8106' --gzip global resolve --modified keep -- 'my-skill'
```

Run doctor with fix:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame '91df042bc8771a60e3310a9f' --gzip doctor --fix
```

Set tags for a skill (always use `--` before tags so dash-prefixed tags are never parsed as flags):
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame '4a7b91e02f33c8d112ab5509' --gzip tags 'my-skill' -- 'frontend' '中文标签'
```

Preview or remove a skill from the library:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame 'c19022ef88a4501d9a7b3c44' --gzip remove --dry-run -- 'my-skill'
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/alice/orca/workspaces/my project' --frame 'd28133fa99b5612e0b8c4d55' --gzip remove -- 'my-skill'
```

Recycle bin and resync:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --frame 'e3a22f1b4c5d6e7f8a9b0c1d' --gzip trash list
"$HOME/.orca-skill-library/bin/orca-skill" --frame 'f4b33a2c5d6e7f8a9b0c1d2e' --gzip trash restore --replace -- 'my-skill-20261214T141500Z'
"$HOME/.orca-skill-library/bin/orca-skill" --frame 'a5c44b3d6e7f8a9b0c1d2e3f' --gzip resync -- 'my-skill'
```

> Note: Always pass `--workspace` and `--frame` **before** `--`, and pass skill names/tags after `--` so even malformed names starting with `-` are never misinterpreted as flags.

---

## 5. JSON Result Shapes

### Common Envelope
Every JSON output (both `--json` and `--frame`) contains:

```ts
interface BaseResult {
  ok: boolean;
  command: 'list' | 'enable' | 'disable' | 'global' | 'import' | 'install' | 'doctor' | 'tags' | 'remove' | 'trash' | 'resync' | string | null;
  workspace: string;
  library: string;
  errors: CliError[];
}

interface CliError {
  code: string;
  message: string;
  name?: string;
  path?: string;
}

interface TargetDef {
  id: string;
  dir: string;
  mode: 'symlink' | 'mirror';
  agents: string[];
}

interface LinkInfo {
  status: 'linked' | 'missing' | 'conflict' | 'broken';
  mode: 'symlink' | 'mirror';
  hardlinked?: boolean; // managed mirrors: true only for one made by v1.2.1 or older that still shares files with the library
  path: string;
  action?: 'created' | 'unchanged' | 'removed' | 'absent' | 'conflict' | 'skipped_conflict' | 'error' | 'shared' | 'trashed' | 'kept';
  aliasOf?: string; // target folder that is the same physical folder as this one; this entry then shows that folder's state (see Target Folder Aliases)
  userModified?: boolean; // true: our mirror, edited by the user
  possibleLeftover?: boolean; // unmarked folder that only holds library files, see "Half-removed folders"
  target?: string;
  detail?: string;
}
```

> Backwards compatibility: `mode`, `hardlinked` and `userModified` are additive fields. The actions `trashed` and `kept` appear only when the caller passed `--modified`.

### `list`

`cliVersion` (since 1.3.4) is the version of the CLI that answered; it is the version of the plugin it was built with (`plugin/orca-plugin.json`, injected by `scripts/bundle-cli.mjs`; running `cli/src` directly reports `0.0.0-src`). The panel shows an update notice when it is older than the plugin, or missing. The bundled CLI of a local Windows workspace is always current.

`installedAgents` is an optional array of agent IDs in canonical order. The CLI checks the workspace host’s home directories and PATH without launching commands. Claude Code, CodeBuddy and Codex match `~/.claude`, `~/.codebuddy` and `~/.codex` respectively or the corresponding command without the dot. Antigravity matches [`agy`](https://antigravity.google/docs/cheatsheet/) or [`~/.gemini/config/skills` or the legacy `~/.gemini/antigravity` directory](https://antigravity.google/docs/skills/).

The panel uses all supported agents when this field is absent or empty or when Show all agents is on. Detection leaves `agents`, global categories and CLI defaults unchanged. Codex still shares `.agents/skills` with Antigravity, so the panel ignores implied Antigravity access when Antigravity is hidden. Turning off Codex then removes that shared link. Standalone Antigravity links remain visible for removal.
```json
{
  "ok": true,
  "command": "list",
  "cliVersion": "1.3.4",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "targets": [
    { "id": "claude", "dir": ".claude/skills", "mode": "symlink", "agents": ["Claude Code"] },
    { "id": "agents", "dir": ".agents/skills", "mode": "mirror", "agents": ["Codex", "Antigravity"] },
    { "id": "agent", "dir": ".agent/skills", "mode": "mirror", "agents": ["Antigravity"] },
    { "id": "codebuddy", "dir": ".codebuddy/skills", "mode": "symlink", "agents": ["CodeBuddy"] }
  ],
  "agents": [
    { "id": "claude", "label": "Claude", "dirs": [".claude/skills"] },
    { "id": "antigravity", "label": "Antigravity", "dirs": [".agent/skills", ".agents/skills"] },
    { "id": "codebuddy", "label": "CodeBuddy", "dirs": [".codebuddy/skills"] },
    { "id": "codex", "label": "Codex", "dirs": [".agents/skills"] }
  ],
  "globalCategories": ["00 通用辅助"],
  "trashCount": 0,
  "record": {
    "path": "/abs/workspace/.orca-skills.json",
    "exists": true,
    "version": 2,
    "enabled": {
      "alpha": ["claude", "antigravity", "codebuddy", "codex"]
    }
  },
  "skills": [
    {
      "name": "alpha",
      "displayName": "Alpha Skill",
      "description": "Summary from SKILL.md frontmatter",
      "path": "/abs/library/skills/alpha",
      "tags": ["dev", "前端"],
      "fileCount": 3,
      "enabled": true,
      "agents": ["claude", "antigravity", "codebuddy", "codex"],
      "global": false,
      "links": {
        ".claude/skills": { "status": "linked", "mode": "symlink", "path": "/abs/workspace/.claude/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".agents/skills": { "status": "linked", "mode": "mirror", "hardlinked": false, "path": "/abs/workspace/.agents/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".agent/skills": { "status": "missing", "mode": "mirror", "path": "/abs/workspace/.agent/skills/alpha" },
        ".codebuddy/skills": { "status": "linked", "mode": "symlink", "path": "/abs/workspace/.codebuddy/skills/alpha", "target": "/abs/library/skills/alpha" }
      },
      "globalLinks": {
        "~/.claude/skills": { "status": "missing", "mode": "symlink", "path": "/home/user/.claude/skills/alpha" },
        "~/.codebuddy/skills": { "status": "missing", "mode": "symlink", "path": "/home/user/.codebuddy/skills/alpha" },
        "~/.agents/skills": { "status": "missing", "mode": "mirror", "path": "/home/user/.agents/skills/alpha" }
      }
    }
  ],
  "missingFromLibrary": [
    {
      "name": "removed-skill",
      "enabled": true,
      "agents": ["claude", "antigravity", "codebuddy", "codex"],
      "links": {
        ".claude/skills": { "status": "broken", "mode": "symlink", "path": "/abs/workspace/.claude/skills/removed-skill", "target": "/abs/library/skills/removed-skill", "detail": "dangling symlink to library skill" },
        ".agents/skills": { "status": "broken", "mode": "mirror", "hardlinked": false, "path": "/abs/workspace/.agents/skills/removed-skill", "target": "/abs/library/skills/removed-skill", "detail": "library skill missing" },
        ".agent/skills": { "status": "missing", "mode": "mirror", "path": "/abs/workspace/.agent/skills/removed-skill" },
        ".codebuddy/skills": { "status": "missing", "mode": "symlink", "path": "/abs/workspace/.codebuddy/skills/removed-skill" }
      }
    }
  ],
  "staleMirrors": [],
  "canDiscover": true,
  "canGlobalOff": true,
  "canRestore": true,
  "trashCount": 0,
  "errors": []
}
```

### `enable`
```json
{
  "ok": true,
  "command": "enable",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "targets": [],
  "results": [
    {
      "name": "alpha",
      "ok": true,
      "enabled": true,
      "agents": ["claude", "antigravity"],
      "links": {
        ".claude/skills": { "status": "linked", "mode": "symlink", "action": "created", "path": "/abs/workspace/.claude/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".agents/skills": { "status": "missing", "mode": "mirror", "action": "removed", "path": "/abs/workspace/.agents/skills/alpha" },
        ".agent/skills": { "status": "linked", "mode": "mirror", "hardlinked": false, "action": "created", "path": "/abs/workspace/.agent/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".codebuddy/skills": { "status": "missing", "mode": "symlink", "action": "absent", "path": "/abs/workspace/.codebuddy/skills/alpha" }
      }
    }
  ],
  "record": { "path": "/abs/workspace/.orca-skills.json", "exists": true, "version": 2, "enabled": { "alpha": ["claude", "antigravity"] } },
  "gitExclude": { "updated": true, "path": "/abs/repo/.git/info/exclude", "entries": ["/.orca-skills.json", "/.agent/skills/alpha", "/.claude/skills/alpha"] },
  "errors": []
}
```

### `disable`
```json
{
  "ok": true,
  "command": "disable",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "targets": [],
  "results": [
    {
      "name": "alpha",
      "ok": true,
      "wasEnabled": true,
      "enabled": false,
      "agents": [],
      "links": {
        ".claude/skills": { "status": "missing", "mode": "symlink", "action": "removed", "path": "/abs/workspace/.claude/skills/alpha" },
        ".agents/skills": { "status": "missing", "mode": "mirror", "action": "absent", "path": "/abs/workspace/.agents/skills/alpha" },
        ".agent/skills": { "status": "missing", "mode": "mirror", "action": "absent", "path": "/abs/workspace/.agent/skills/alpha" },
        ".codebuddy/skills": { "status": "conflict", "mode": "symlink", "action": "skipped_conflict", "path": "/abs/workspace/.codebuddy/skills/alpha", "detail": "existing directory" }
      }
    }
  ],
  "record": { "path": "/abs/workspace/.orca-skills.json", "exists": true, "version": 2, "enabled": {} },
  "gitExclude": { "updated": true, "path": "/abs/repo/.git/info/exclude", "entries": ["/.orca-skills.json"] },
  "errors": []
}
```

### `global` (status)
```json
{
  "ok": true,
  "command": "global",
  "action": "status",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "home": "/home/user",
  "globalCategories": ["00 通用辅助"],
  "skills": [
    {
      "name": "common-a",
      "tags": ["00 通用辅助"],
      "links": {
        "~/.claude/skills": { "status": "linked", "mode": "symlink", "path": "/home/user/.claude/skills/common-a", "target": "/abs/library/skills/common-a" },
        "~/.codebuddy/skills": { "status": "linked", "mode": "symlink", "path": "/home/user/.codebuddy/skills/common-a", "target": "/abs/library/skills/common-a" },
        "~/.agents/skills": { "status": "linked", "mode": "mirror", "hardlinked": false, "path": "/home/user/.agents/skills/common-a", "target": "/abs/library/skills/common-a" }
      }
    }
  ],
  "conflicts": [
    { "name": "clash-global", "dir": "~/.claude/skills", "path": "/home/user/.claude/skills/clash-global", "detail": "existing directory" }
  ],
  "errors": []
}
```

### `global set` / `global sync`
```json
{
  "ok": true,
  "command": "global",
  "action": "set",
  "category": "00 通用辅助",
  "enabled": true,
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "home": "/home/user",
  "globalCategories": ["00 通用辅助"],
  "linked": [
    { "name": "common-a", "dir": "~/.claude/skills", "mode": "symlink", "path": "/home/user/.claude/skills/common-a" }
  ],
  "removed": [],
  "conflicts": [],
  "workspacesCleaned": [
    { "workspace": "/abs/workspace-a", "skills": ["common-a"] }
  ],
  "errors": []
}
```

### `global resolve`
```json
{
  "ok": true,
  "command": "global",
  "action": "resolve",
  "name": "common-a",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "settled": [{ "action": "trashed", "path": "/home/user/.agents/skills/common-a", "trashId": "common-a-20261214T141500Z" }],
  "linked": [{ "name": "common-a", "dir": "~/.agents/skills", "mode": "mirror", "hardlinked": false, "path": "/home/user/.agents/skills/common-a" }],
  "removed": [],
  "errors": []
}
```

### `global skill`
```json
{
  "ok": true,
  "command": "global",
  "action": "skill",
  "name": "common-a",
  "off": true,
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "home": "/home/user",
  "settled": [],
  "linked": [],
  "removed": [{ "name": "common-a", "dir": "~/.claude/skills", "mode": "symlink", "path": "/home/user/.claude/skills/common-a" }],
  "conflicts": [],
  "workspacesCleaned": [],
  "errors": []
}
```

### `import`
```json
{
  "ok": true,
  "command": "import",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "name": "alpha",
  "source": "/abs/source/alpha",
  "destination": "/abs/library/skills/alpha",
  "replaced": false,
  "trashedPath": null,
  "fileCount": 4,
  "totalBytes": 2048,
  "errors": []
}
```

### `install` (step 1)
```json
{
  "ok": true,
  "command": "install",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "phase": "scan",
  "token": "634be57214055be533abbc96",
  "source": { "owner": "anthropics", "repo": "skills", "ref": "main", "path": "skills", "url": "https://github.com/anthropics/skills/tree/main/skills", "commit": "c82f95bc9d46711013adb11f692bcd915f559ce0" },
  "candidates": [
    { "name": "pdf", "displayName": "pdf", "description": "PDF toolkit…", "path": "skills/pdf", "fileCount": 12, "totalBytes": 120000, "exists": false, "problem": null }
  ],
  "truncated": false,
  "errors": []
}
```

### `install` (step 2)
```json
{
  "ok": true,
  "command": "install",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "phase": "install",
  "source": { "owner": "anthropics", "repo": "skills", "ref": "main", "path": "skills", "url": "…", "commit": "…" },
  "installed": [{ "name": "pdf", "path": "skills/pdf", "replaced": false, "trashedPath": null, "fileCount": 12 }],
  "failed": [],
  "errors": []
}
```

### `doctor`
```json
{
  "ok": true,
  "command": "doctor",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "fix": false,
  "healthy": true,
  "targets": [],
  "record": { "path": "/abs/workspace/.orca-skills.json", "exists": true, "version": 2, "enabled": { "alpha": ["claude", "antigravity", "codebuddy", "codex"] } },
  "issues": [
    {
      "type": "broken_link",
      "name": "alpha",
      "target": ".agents/skills",
      "mode": "mirror",
      "hardlinked": false,
      "path": "/abs/workspace/.agents/skills/alpha",
      "detail": "mirror out of date",
      "message": "Broken mirror for \"alpha\" at /abs/workspace/.agents/skills/alpha (mirror out of date)",
      "fixable": true
    }
  ],
  "fixed": [
    {
      "action": "recreated_link",
      "name": "alpha",
      "target": ".agents/skills",
      "mode": "mirror",
      "hardlinked": false,
      "path": "/abs/workspace/.agents/skills/alpha"
    }
  ],
  "gitExclude": { "updated": false, "path": null, "entries": [] },
  "errors": []
}
```
With `--fix`, the payload also includes `globalSync` (same shape as in `tags`).

### `tags`
```json
{
  "ok": true,
  "command": "tags",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "name": "alpha",
  "tags": ["dev", "前端"],
  "globalSync": {
    "globalCategories": ["00 通用辅助"],
    "linked": [],
    "removed": [],
    "conflicts": [],
    "workspacesCleaned": []
  },
  "errors": []
}
```
`globalSync` mirrors the `global sync` result run automatically after tags change (`linked`/`removed` entries include `name`, `dir`, `mode`, optional `hardlinked`, `path`).

### `remove`
```json
{
  "ok": true,
  "command": "remove",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "name": "alpha",
  "dryRun": false,
  "workspaces": [
    { "path": "/abs/workspace-a", "present": true, "action": "disabled" },
    { "path": "/abs/workspace-b", "present": false, "action": "not_present" }
  ],
  "trashedTo": "/abs/library/.trash/alpha-20261214T141500Z",
  "modified": [],
  "settled": [],
  "globalRemoved": [
    { "name": "alpha", "dir": "~/.claude/skills", "mode": "symlink", "path": "/home/user/.claude/skills/alpha" }
  ],
  "globalSync": {
    "globalCategories": ["00 通用辅助"],
    "linked": [],
    "removed": [],
    "conflicts": [],
    "workspacesCleaned": []
  },
  "errors": []
}
```

Per-workspace `action` values in `remove`:
- `"disabled"` — owned links/mirrors removed, record updated, git exclude refreshed (real run)
- `"would_disable"` — skill is present and would be disabled (`--dry-run`)
- `"not_present"` — skill is not listed in record and has no owned entries in this workspace
- `"missing"` — workspace directory no longer exists
- `"error"` — workspace blocked removal (includes `errors: CliError[]` explaining why)

`modified` lists the copies the user edited (`{ scope: "workspace" | "global", workspace, target, path }`); `settled` what `--modified` did with them (`{ action: "trashed" | "kept", path, trashId? }`).

`globalRemoved` lists the owned global entries removed before trashing the library folder; `globalSync` is the automatic `global sync` result run after removal.

### `trash` (`list` / `restore` / `delete` / `empty`)

`trash list` (also the default action for `trash`):
```json
{
  "ok": true,
  "command": "trash",
  "action": "list",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "items": [
    {
      "id": "alpha-20261214T141500Z",
      "name": "alpha",
      "displayName": "Alpha Skill",
      "description": "Summary from SKILL.md frontmatter",
      "trashedAt": "2026-12-14T14:15:00.000Z",
      "reason": "replace",
      "tags": ["dev"],
      "fileCount": 3,
      "existsInLibrary": true
    }
  ],
  "errors": []
}
```

`trash restore [--replace] <id>`:
```json
{
  "ok": true,
  "command": "trash",
  "action": "restore",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "id": "alpha-20261214T141500Z",
  "name": "alpha",
  "replaced": false,
  "trashedPath": null,
  "tags": ["dev"],
  "errors": []
}
```
When `--replace` moves an existing library copy into `.trash/`, `replaced` is `true` and `trashedPath` is that new trash entry path.

`trash delete <id>`:
```json
{
  "ok": true,
  "command": "trash",
  "action": "delete",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "id": "alpha-20261214T141500Z",
  "name": "alpha",
  "errors": []
}
```

`trash empty`:
```json
{
  "ok": true,
  "command": "trash",
  "action": "empty",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "deletedCount": 2,
  "deletedIds": ["alpha-20261214T141500Z", "beta-20261214T150000Z"],
  "errors": []
}
```

### `resync`
```json
{
  "ok": true,
  "command": "resync",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "stale": true,
  "synced": ["alpha"],
  "errors": []
}
```
`synced` lists the skill names processed (with `--stale`, only those that had stale mirrors rebuilt; `"stale": true` is included only when `--stale` was passed; an error for one name does not stop the others).

---

## 6. Link Statuses

| Status | `symlink` mode meaning | `mirror` mode meaning | Managed by `orca-skill`? |
|---|---|---|---|
| `linked` | Symlink resolving to `<lib>/skills/<name>` (valid skill dir with `SKILL.md`) | Real dir with matching `.orca-skill-managed.json`, every library file present & identical (same SHA-256), no extra files | Yes |
| `missing` | No entry at `<workspace>/<target>/<name>` | No entry at `<workspace>/<target>/<name>` | N/A |
| `conflict` | Real file/dir, non-dir parent, or foreign symlink (live or dangling) | Real dir without our valid marker, marker for another skill/library, non-directory entry, foreign symlink, or mirror modified by user (`detail: "mirror modified by user"`, `userModified: true`) | **No — never modified or deleted** without `--modified` |
| `broken` | Symlink to `<lib>/skills/<name>`, but target is missing, not a dir, or missing `SKILL.md` | Our unmodified mirror whose files differ from library (`mirror out of date`, `mirror missing files`, `library skill missing`), a hard-linked mirror from v1.2.1 or older (`mirror shares files with the library`), or an old-style symlink pointing to `<lib>/skills/<name>` (`legacy symlink, needs mirror`) | Yes (re-syncable by `enable` / `doctor --fix` when library skill exists) |

Tool-generated entries inside a mirror (`__pycache__/`, `*.pyc`, `*.pyo`, `.DS_Store`, `Thumbs.db`, `desktop.ini`) are ignored in these checks and do not turn a mirror into `conflict`. A target folder that aliases another target's physical folder reports the primary folder's status and uses `action: "shared"` in command results.

---

## 7. Exit Codes & Error Codes

### Exit Codes

| Exit Code | Meaning |
|---|---|
| `0` | Success (`ok: true`) |
| `1` | Usage error (bad flags, missing required arguments, unknown command, invalid skill/trash name, workspace is not a directory) |
| `2` | Partial / conflicts (`LINK_CONFLICT` or `MIRROR_MODIFIED` during `enable`/`disable`/`global`/`trash` or unresolved issues reported by `doctor` / `doctor --fix`; `SKILL_IS_GLOBAL` on `enable`) |
| `3` | Not found (skill missing from library on `enable`/`resync`, source path missing on `import`, workspace path does not exist, trash entry missing on `trash restore`/`delete`) |
| `4` | Other failure (malformed/invalid record or metadata, duplicate skill on `import` without `--replace`, `SKILL_EXISTS` on `trash restore` without `--replace`, `REMOVE_BLOCKED`, `LOCK_TIMEOUT`, import safety limit exceeded, I/O error) |

When a multi-skill command encounters multiple error categories, exit code precedence is: `4` > `3` > `1` > `2` > `0`.

### Error Codes

| `errors[].code` | Typical Exit Code | Description |
|---|---|---|
| `USAGE_ERROR` | `1` | Missing command/argument, missing flag value, invalid `--frame` nonce, or flag used with wrong subcommand |
| `UNKNOWN_COMMAND` | `1` | Unrecognized subcommand |
| `UNKNOWN_FLAG` | `1` | Unrecognized CLI option |
| `CONFLICTING_FLAGS` | `1` | `--json` and `--frame` passed together |
| `INVALID_NAME` | `1` | Skill name fails `^[A-Za-z0-9][A-Za-z0-9._-]*$`, contains `/`, `\`, or `..`, is a reserved name (`Object.prototype` member, Windows device name such as `CON`/`NUL.txt`, or ends with `.`), or a trash entry id is invalid |
| `INVALID_TAG` | `1` | Tag exceeds 32 Unicode code points, contains comma or control char/newline, or exceeds 20 tags |
| `WORKSPACE_NOT_DIRECTORY` | `1` | `--workspace` points to a non-directory |
| `INVALID_SOURCE` | `1` | `import` source path is not a directory |
| `INVALID_URL` | `1` | `install` link is not a GitHub repository link, or a decoded path segment contains `/`, `\`, `..`, `.` or control characters |
| `LINK_CONFLICT` | `2` | Real file/dir, user-modified mirror, or foreign symlink at target/global path (left untouched) |
| `MIRROR_MODIFIED` | `2` | (`enable`/`disable`) A copy that would have to be removed was edited by the user; pass `--modified trash` or `--modified keep` |
| `SKILL_IS_GLOBAL` | `2` | (`enable`) Skill belongs to a global category and cannot be enabled per-workspace (other skills still proceed) |
| `MISSING_LINK` | `2` | (`doctor`) Skill enabled in record, symlink missing on disk |
| `BROKEN_LINK` | `2` | (`doctor`) Dangling/broken library symlink |
| `UNRECORDED_LINK` | `2` | (`doctor`) Library symlink exists on disk but not in `.orca-skills.json` |
| `SKILL_MISSING_FROM_LIBRARY` | `2` | (`doctor`) Skill enabled in `.orca-skills.json` no longer exists in library |
| `SKILL_NOT_FOUND` | `3` | Requested skill does not exist in `<lib>/skills/<name>/SKILL.md` |
| `SOURCE_NOT_FOUND` | `3` | `import` source path does not exist |
| `PATH_NOT_FOUND` | `3` | `install` link's folder does not exist in the repository or does not resolve inside the downloaded checkout |
| `DOWNLOAD_EXPIRED` | `3` | `install --from` token names no download (used, pruned after one hour, or never made) |
| `WORKSPACE_NOT_FOUND` | `3` | `--workspace` path does not exist |
| `TRASH_NOT_FOUND` | `3` | `trash restore`/`trash delete` names a missing or invalid trash entry |
| `SKILL_ALREADY_EXISTS` | `4` | `import` target already exists and `--replace` was not passed |
| `SKILL_EXISTS` | `4` | `trash restore`: a skill with the target name already exists in the library and `--replace` was not passed |
| `TRASH_NO_SKILL_MD` | `4` | `trash restore`: the entry is an edited copy without a `SKILL.md`; nothing is moved |
| `MISSING_SKILL_MD` | `4` | `import` source folder does not contain `SKILL.md` |
| `IMPORT_SAME_PATH` | `4` | `import` source and destination resolve to the same directory |
| `SYMLINK_ESCAPE` | `4` | `import` source contains a symlink resolving outside the source directory |
| `IMPORT_TOO_MANY_FILES` | `4` | `import` source contains more than 2000 files |
| `IMPORT_TOO_LARGE` | `4` | `import` source exceeds 50 MiB total file size |
| `UNSUPPORTED_FILE_TYPE` | `4` | `import` source contains special files (FIFO/socket/device) |
| `REPO_NOT_FOUND` | `4` | `install`: GitHub asked for credentials — the repository does not exist or is private |
| `REF_NOT_FOUND` | `4` | `install`: the branch, tag or commit in the link does not exist (branch names containing `/` are tried as well) |
| `DOWNLOAD_FAILED` | `4` | `install`: `git` failed for another reason (network, timeout) |
| `GIT_NOT_FOUND` | `4` | `install`: `git` is not installed on the server |
| `NOT_IN_DOWNLOAD` | `4` | `install --from`: a requested name is not among the download's candidates |
| `INVALID_RECORD` | `4` | `.orca-skills.json` contains malformed JSON or wrong schema |
| `INVALID_META` | `4` | `<lib>/meta.json` contains malformed JSON or wrong schema; `remove` and `trash restore` validate this before touching anything |
| `INVALID_REGISTRY` | `4` | `<lib>/workspaces.json` contains malformed JSON or wrong schema |
| `REMOVE_BLOCKED` | `4` | `remove` preflight/cleanup was blocked (e.g. `mirror modified by user`, unreadable record) and stopped before trashing the library skill; nothing is changed on preflight failures |
| `LOCK_TIMEOUT` | `4` | Another process kept the library lock for longer than the timeout; nothing was changed |
| `RECORD_READ_ERROR` | `4` | Failed reading `.orca-skills.json` |
| `WORKSPACE_ACCESS_ERROR` | `4` | Cannot access/resolve workspace directory |
| `GIT_EXCLUDE_ERROR` | `4` | Failed updating git `info/exclude` |
| `FILE_IN_USE` | `4` | Another program has a file of a skill folder open (the message names it when it can be found). That folder was not changed; close the program and run the command again |
| `IO_ERROR` | `4` | Filesystem operation failed (including an unreadable `meta.json` before a `remove`/`trash restore` mutation) |
| `INTERNAL_ERROR` | `4` | Unexpected runtime error |

> Note: there is no separate `META_ERROR` code in the current CLI. `remove` and `trash restore` read `meta.json` before any mutation and fail early with `INVALID_META` (malformed JSON / invalid schema) or `IO_ERROR` (unreadable file). `DUPLICATE_NAME` is reported only as a candidate `problem` by `install` step 1, not in the top-level `errors[]`.
