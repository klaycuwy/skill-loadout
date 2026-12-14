# `orca-skill` CLI & Plugin Protocol Specification

Version: `0.3.0`  
Runtime: Node.js 24+ (ESM, zero third-party dependencies)  
Source: `cli/orca-skill.mjs` (installed on server as `~/.orca-skill-library/bin/orca-skill`)

---

## 1. Overview & Configuration

`orca-skill` manages workspace-scoped links and hard-linked mirrors from a shared server-side skill library into each AI coding agent's project-level skill folder.

### Library Root
- Environment variable: `ORCA_SKILL_LIBRARY`
- Optional CLI override: `--library <path>`
- Default: `~/.orca-skill-library`
- Layout:
  - `<lib>/skills/<name>/SKILL.md` — canonical skill directories (never scanned directly by agents)
  - `<lib>/meta.json` — library-wide skill metadata (tags; see below)
  - `<lib>/workspaces.json` — registry of known workspace realpaths (see below)
  - `<lib>/.trash/<name>-<timestamp>` — backups moved here by `import --replace` and `remove`
  - `<lib>/bin/orca-skill` — installed executable (installed separately by T5)

### Library Metadata (`<lib>/meta.json`)
```json
{
  "version": 1,
  "skills": {
    "alpha": {
      "tags": ["dev", "前端"]
    }
  }
}
```
- Written atomically via temp file + rename.
- Missing file means no tags (`[]` for every skill).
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
- Per-workspace record: `<workspace>/.orca-skills.json`:
  ```json
  {
    "version": 1,
    "enabled": ["alpha", "beta"]
  }
  ```
  - `enabled` is deduplicated and sorted in ASCII/code-point order.
  - Written atomically via a temporary sibling file + `rename`.

### Target Skill Directories

Defined in one table (`TARGETS` in `cli/orca-skill.mjs`):

| `id` | `dir` | `mode` | Agents |
|---|---|---|---|
| `claude` | `.claude/skills` | `symlink` | Claude Code |
| `agents` | `.agents/skills` | `mirror` | Codex, Antigravity |
| `codebuddy` | `.codebuddy/skills` | `symlink` | CodeBuddy |

#### Link Modes: `symlink` vs `mirror`
- **`symlink`** (`.claude/skills`, `.codebuddy/skills`): creates a directory symlink `<workspace>/<dir>/<name>` whose absolute target is `<lib>/skills/<name>`.
- **`mirror`** (`.agents/skills`, required because Antigravity ignores symlinked skill directories and symlinked `SKILL.md` files): creates a real directory `<workspace>/<dir>/<name>/` reproducing the library skill tree:
  - Real subdirectories matching the library skill.
  - Every regular file is **hard-linked** (`fs.linkSync`) to the corresponding library file. If hard-linking fails (e.g., `EXDEV`, `EPERM`, `ENOTSUP`, `EMLINK`), it automatically falls back to copying that file (preserving permissions) and records `hardlink: false`.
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
        "SKILL.md": { "size": 128, "sha256": "<64-hex>", "hardlink": true },
        "GUIDE.md": { "size": 13, "sha256": "<64-hex>", "hardlink": false, "symlink": "docs/guide.md" }
      }
    }
    ```
  - **Safe removal**: `disable` and `doctor --fix` only remove a mirror directory when its ownership marker belongs to this skill and library AND every file in the directory still matches the marker's recorded hash (or remains hard-linked to the library inode) with no extra user files/dirs. If the user added or modified files inside the mirror, removal is refused with `status: "conflict"` and `detail: "mirror modified by user"`. Deletion walks the directory with `lstat` and never follows symlinks outside it.
  - **Legacy symlink migration**: an older symlink at `.agents/skills/<name>` pointing to `<lib>/skills/<name>` counts as ours; `list` reports `status: "broken"` (`detail: "legacy symlink, needs mirror"`), `enable` and `doctor --fix` replace it with a mirror, and `disable` unlinks it cleanly.

### Git Local Exclude
When `<workspace>` is inside a git work tree (`git rev-parse --is-inside-work-tree === "true"`), `enable`, `disable`, and `doctor --fix` regenerate a managed block inside the file returned by `git rev-parse --git-path info/exclude` (works for both standard checkouts and linked worktrees created via `git worktree add`):

```gitignore
# >>> orca-skill (managed)
/.orca-skills.json
/.agents/skills/alpha
/.claude/skills/alpha
/.codebuddy/skills/alpha
# <<< orca-skill (managed)
```

- Existing user lines before/after the markers are preserved verbatim.
- Only paths owned by `orca-skill` (managed symlinks, managed mirror directories, and `.orca-skills.json`) are listed; conflicted user directories/files are never excluded. Note that `/.agents/skills/<name>` matches both a symlink and a mirror directory in git's exclude rules.
- If `<workspace>` is a subdirectory of a git repository, entries are prefixed relative to the git toplevel (e.g. `/packages/app/.orca-skills.json`).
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
| `-h`, `--help` | Print usage text (human mode) |
| `-v`, `--version` | Print CLI version (human mode) |

Use `--` to stop flag parsing before positional arguments.

### Skill Name Rules
Every `<name>` must match `^[A-Za-z0-9][A-Za-z0-9._-]*$`, be at most 255 characters, and contain no `/`, `\`, or `..`.

### Subcommands

#### `list`
```sh
orca-skill list [--workspace <path>] [--json | --frame <nonce>]
```
Lists every valid skill in `<lib>/skills/<name>/` (containing `SKILL.md`) with parsed YAML frontmatter `name`/`description` (missing or malformed frontmatter is tolerated), `tags` from `<lib>/meta.json` (`[]` if none), `fileCount` (recursive regular file count inside the library skill dir without following symlinks), enabled state per `.orca-skills.json`, and per-target link status. Also lists enabled record entries whose skill is no longer present in the library (`missingFromLibrary`). If `<workspace>/.orca-skills.json` already exists, registers `<workspace>` in `<lib>/workspaces.json`.

#### `enable <name...>`
```sh
orca-skill enable <name...> [--workspace <path>] [--json | --frame <nonce>]
```
Validates each `<name>` and checks `<lib>/skills/<name>/SKILL.md` exists. For each target folder:
- Creates parent directories (`mkdir -p`) as needed.
- Absent → creates symlink (`symlink` mode, **absolute** target `<lib>/skills/<name>`) or hard-linked mirror (`mirror` mode).
- Already linked and up-to-date → no-op (`action: "unchanged"`).
- Mirror target is `broken` and owned (out of date, missing files, or legacy symlink) → atomically re-syncs/migrates to an up-to-date mirror (`action: "created"`), even if already enabled in `.orca-skills.json`.
- Existing unmanaged file/dir, user-modified mirror, or foreign symlink → reports `conflict` (`LINK_CONFLICT`), never modifies it.

Adds `<name>` to `.orca-skills.json` and updates git `info/exclude`. Idempotent.

#### `disable <name...>`
```sh
orca-skill disable <name...> [--workspace <path>] [--json | --frame <nonce>]
```
Removes **only** symlinks whose target resolves to `<lib>/skills/<name>` (including legacy/dangling library symlinks) and **unmodified** managed mirror directories carrying our ownership marker. Leaves unmanaged real directories, regular files, user-modified mirrors (`detail: "mirror modified by user"`), and foreign symlinks untouched and reports them as `skipped_conflict` (`LINK_CONFLICT`). Removes `<name>` from `.orca-skills.json` and updates git `info/exclude`. Never deletes anything inside `<lib>`. Idempotent.

#### `import <path> [--name <name>] [--replace]`
```sh
orca-skill import <path> [--name <name>] [--replace] [--json | --frame <nonce>]
```
Copies a skill folder (must contain `SKILL.md`) into `<lib>/skills/<name>` (defaults `<name>` to `basename(<path>)`).
- Refuses if `<lib>/skills/<name>` already exists unless `--replace` is given.
- With `--replace`, copies into a staging directory first, moves the previous copy to `<lib>/.trash/<name>-<YYYYMMDDTHHMMSSZ>`, then atomically renames the staged copy into place.
- Safety checks (performed before writing):
  - Refuses any symlink (live or dangling) that resolves outside the source directory (`SYMLINK_ESCAPE`).
  - Preserves internal symlinks as relative symlinks without recursing into them.
  - Refuses more than `2000` files (`IMPORT_TOO_MANY_FILES`) or more than `50 MiB` (`52,428,800` bytes, `IMPORT_TOO_LARGE`).

#### `doctor [--fix]`
```sh
orca-skill doctor [--fix] [--workspace <path>] [--json | --frame <nonce>]
```
Checks workspace integrity:
- Missing links/mirrors for enabled skills (`missing_link`)
- Broken library symlinks, outdated/incomplete mirrors, or legacy symlinks on mirror targets (`broken_link`)
- Conflicts on enabled skills or unrecorded user-modified mirrors (`conflict`)
- Managed library symlinks/mirrors present on disk but not listed in `.orca-skills.json` (`unrecorded_link`)
- Record entries missing from the library (`missing_from_library`)

With `--fix`, only creates missing links/mirrors, re-syncs outdated mirrors / migrates legacy symlinks for valid enabled skills, and removes unmodified unrecorded/broken library symlinks or mirrors; **never** modifies conflicts (real dirs/files, user-modified mirrors, or foreign symlinks) and never deletes user project-local skills. Regenerates git `info/exclude` and registers `<workspace>` in `<lib>/workspaces.json`.

#### `tags <name> [--] [tag...]`
```sh
orca-skill tags <name> [--] [tag...] [--json | --frame <nonce>]
```
Sets `<name>`'s tags in `<lib>/meta.json` to exactly the given list (passing no tags clears them). `<name>` must exist in the library (`SKILL_NOT_FOUND` otherwise).
- Tag normalization & validation rules:
  - Reject any tag containing control characters (`U+0000`–`U+001F`, `U+007F`–`U+009F`, including `\n`, `\r`, `\t`) or `,` (comma).
  - Trim leading/trailing spaces and drop empty entries.
  - Deduplicate case-sensitively, preserving first-occurrence order.
  - Each tag must be `1–32` Unicode code points (`Array.from(tag).length`, Chinese/Unicode allowed).
  - At most `20` tags per skill.
  - Any violation returns `INVALID_TAG` (exit code `1`) and writes nothing to `meta.json`.

#### `remove <name> [--dry-run]`
```sh
orca-skill remove <name> [--dry-run] [--workspace <path>] [--json | --frame <nonce>]
```
Safely removes a skill from all known workspaces and moves its library directory to `<lib>/.trash/<name>-<YYYYMMDDTHHMMSSZ>` (rename; never `rm`), deleting its entry from `<lib>/meta.json`.
- **Affected workspaces**: `<lib>/workspaces.json` ∪ current `--workspace` (deduplicated, sorted).
- A skill is `present: true` in an existing workspace if `.orca-skills.json` lists `<name>` OR any target directory contains an entry we own for `<name>` (a symlink pointing to `<lib>/skills/<name>` or a mirror directory with our `.orca-skill-managed.json` marker).
- **`--dry-run`**: makes no filesystem changes and reports per-workspace actions (`would_disable`, `not_present`, `missing`, or `error` if a blocker such as `mirror modified by user` is detected).
- **Real run**: runs `disable <name>` logic in each present workspace (removing owned symlinks/mirrors, updating `.orca-skills.json`, refreshing git `info/exclude`).
  - If any workspace encounters a blocking problem that leaves our managed entry behind (e.g. `mirror modified by user`, I/O error, corrupt record), `remove` **stops before touching the library** and returns `ok: false`, `trashedTo: null`, `errors: [{ code: "REMOVE_BLOCKED", ... }]` (exit code `4`); workspaces already cleaned remain cleaned and are reported in `workspaces[]`.
  - Unmanaged conflicts that are **not** ours (e.g. a user's real directory with the same name and no marker) do **not** block removal and are left untouched.

---

## 3. Output Modes & `--frame <nonce>` Protocol

### Human Mode (default)
Concise human-readable summary on stdout (fatal errors on stderr).

### JSON Mode (`--json`)
Single JSON document on stdout. Errors are included inside the JSON `errors` array.

### Framed Mode (`--frame <nonce>`)
Designed for the Orca plugin worker executing commands in a PTY (`terminal.create` + `terminal.read`), where terminal column wrapping (typically 80 columns) and shell prompts/echo would otherwise corrupt raw JSON.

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
    .join('');

  const jsonText = Buffer.from(b64, 'base64').toString('utf8');
  return { exitCode, payload: JSON.parse(jsonText) };
}
```

---

## 4. Exact Shell Command for the Plugin Worker

The plugin worker runs on the user's desktop client and invokes `orca-skill` on the remote workspace host through `terminal.create({ workspaceId, command })`.

### POSIX Single-Quote Helper
Always single-quote every dynamic argument (`workspacePath`, skill names, etc.) to safely handle spaces, `$`, backticks, quotes, and newlines:

```ts
function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
```

### Command Template
Use `$HOME/.orca-skill-library/bin/orca-skill` (double-quoted `$HOME` expands safely even if `$HOME` contains spaces, while keeping the rest literal; or fall back to `orca-skill` on `PATH` if desired):

```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '<escaped-workspace-path>' --frame '<nonce>' <subcommand> [args...]
```

### Concrete Examples (Workspace Path Containing Spaces)

List skills in `/home/klaycuwy/orca/workspaces/orca skill/my project`:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/klaycuwy/orca/workspaces/orca skill/my project' --frame 'f83a91c04d2e7b11a09c5e21' list
```

Enable a skill:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/klaycuwy/orca/workspaces/orca skill/my project' --frame 'b20944ef8a117c3305e12d88' enable -- 'my-skill'
```

Disable a skill:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/klaycuwy/orca/workspaces/orca skill/my project' --frame '7c4e1290aa5190fe3b2c8104' disable -- 'my-skill'
```

Run doctor with fix:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/klaycuwy/orca/workspaces/orca skill/my project' --frame '91df042bc8771a60e3310a9f' doctor --fix
```

Set tags for a skill (always use `--` before tags so dash-prefixed tags are never parsed as flags):
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/klaycuwy/orca/workspaces/orca skill/my project' --frame '4a7b91e02f33c8d112ab5509' tags 'my-skill' -- 'frontend' '中文标签'
```

Preview or remove a skill from the library:
```sh
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/klaycuwy/orca/workspaces/orca skill/my project' --frame 'c19022ef88a4501d9a7b3c44' remove --dry-run -- 'my-skill'
"$HOME/.orca-skill-library/bin/orca-skill" --workspace '/home/klaycuwy/orca/workspaces/orca skill/my project' --frame 'd28133fa99b5612e0b8c4d55' remove -- 'my-skill'
```

> Note: Always pass `--workspace` and `--frame` **before** `--`, and pass skill names after `--` so even malformed names starting with `-` are never misinterpreted as flags.

---

## 5. JSON Result Shapes

### Common Envelope
Every JSON output (both `--json` and `--frame`) contains:

```ts
interface BaseResult {
  ok: boolean;
  command: 'list' | 'enable' | 'disable' | 'import' | 'doctor' | 'tags' | 'remove' | string | null;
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
  hardlinked?: boolean; // present for managed mirror directories; false if any regular file fell back to copy
  path: string;
  action?: 'created' | 'unchanged' | 'removed' | 'absent' | 'conflict' | 'skipped_conflict' | 'error';
  target?: string;
  detail?: string;
}
```

> Backwards compatibility: `mode` and `hardlinked` are strictly additive fields. All existing fields, `status` values, `action` values, and exit codes are unchanged, so the Orca plugin panel and worker require no protocol changes.

### `list`
```json
{
  "ok": true,
  "command": "list",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "targets": [
    { "id": "claude", "dir": ".claude/skills", "mode": "symlink", "agents": ["Claude Code"] },
    { "id": "agents", "dir": ".agents/skills", "mode": "mirror", "agents": ["Codex", "Antigravity"] },
    { "id": "codebuddy", "dir": ".codebuddy/skills", "mode": "symlink", "agents": ["CodeBuddy"] }
  ],
  "record": {
    "path": "/abs/workspace/.orca-skills.json",
    "exists": true,
    "version": 1,
    "enabled": ["alpha"]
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
      "links": {
        ".claude/skills": { "status": "linked", "mode": "symlink", "path": "/abs/workspace/.claude/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".agents/skills": { "status": "linked", "mode": "mirror", "hardlinked": true, "path": "/abs/workspace/.agents/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".codebuddy/skills": { "status": "linked", "mode": "symlink", "path": "/abs/workspace/.codebuddy/skills/alpha", "target": "/abs/library/skills/alpha" }
      }
    }
  ],
  "missingFromLibrary": [
    {
      "name": "removed-skill",
      "enabled": true,
      "links": {
        ".claude/skills": { "status": "broken", "mode": "symlink", "path": "/abs/workspace/.claude/skills/removed-skill", "target": "/abs/library/skills/removed-skill", "detail": "dangling symlink to library skill" },
        ".agents/skills": { "status": "broken", "mode": "mirror", "hardlinked": true, "path": "/abs/workspace/.agents/skills/removed-skill", "target": "/abs/library/skills/removed-skill", "detail": "library skill missing" },
        ".codebuddy/skills": { "status": "missing", "mode": "symlink", "path": "/abs/workspace/.codebuddy/skills/removed-skill" }
      }
    }
  ],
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
      "links": {
        ".claude/skills": { "status": "linked", "action": "created", "path": "/abs/workspace/.claude/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".agents/skills": { "status": "linked", "action": "unchanged", "path": "/abs/workspace/.agents/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".codebuddy/skills": { "status": "conflict", "action": "conflict", "path": "/abs/workspace/.codebuddy/skills/alpha", "detail": "existing directory" }
      }
    }
  ],
  "record": { "path": "/abs/workspace/.orca-skills.json", "exists": true, "version": 1, "enabled": ["alpha"] },
  "gitExclude": { "updated": true, "path": "/abs/repo/.git/info/exclude", "entries": ["/.orca-skills.json", "/.agents/skills/alpha", "/.claude/skills/alpha"] },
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
      "links": {
        ".claude/skills": { "status": "missing", "action": "removed", "path": "/abs/workspace/.claude/skills/alpha" },
        ".agents/skills": { "status": "missing", "action": "absent", "path": "/abs/workspace/.agents/skills/alpha" },
        ".codebuddy/skills": { "status": "conflict", "action": "skipped_conflict", "path": "/abs/workspace/.codebuddy/skills/alpha", "detail": "existing directory" }
      }
    }
  ],
  "record": { "path": "/abs/workspace/.orca-skills.json", "exists": true, "version": 1, "enabled": [] },
  "gitExclude": { "updated": true, "path": "/abs/repo/.git/info/exclude", "entries": ["/.orca-skills.json"] },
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
  "record": { "path": "/abs/workspace/.orca-skills.json", "exists": true, "version": 1, "enabled": ["alpha"] },
  "issues": [
    {
      "type": "broken_link",
      "name": "alpha",
      "target": ".agents/skills",
      "mode": "mirror",
      "hardlinked": true,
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
      "hardlinked": true,
      "path": "/abs/workspace/.agents/skills/alpha"
    }
  ],
  "gitExclude": { "updated": false, "path": null, "entries": [] },
  "errors": []
}
```

### `tags`
```json
{
  "ok": true,
  "command": "tags",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "name": "alpha",
  "tags": ["dev", "前端"],
  "errors": []
}
```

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
  "errors": []
}
```

Per-workspace `action` values in `remove`:
- `"disabled"` — owned links/mirrors removed, record updated, git exclude refreshed (real run)
- `"would_disable"` — skill is present and would be disabled (`--dry-run`)
- `"not_present"` — skill is not listed in record and has no owned entries in this workspace
- `"missing"` — workspace directory no longer exists
- `"error"` — workspace blocked removal (includes `errors: CliError[]` explaining why)

---

## 6. Link Statuses

| Status | `symlink` mode meaning | `mirror` mode meaning | Managed by `orca-skill`? |
|---|---|---|---|
| `linked` | Symlink resolving to `<lib>/skills/<name>` (valid skill dir with `SKILL.md`) | Real dir with matching `.orca-skill-managed.json`, every library file present & identical (same inode when hardlinked, same SHA-256 when copied), no extra files | Yes |
| `missing` | No entry at `<workspace>/<target>/<name>` | No entry at `<workspace>/<target>/<name>` | N/A |
| `conflict` | Real file/dir, non-dir parent, or foreign symlink (live or dangling) | Real dir without our valid marker, marker for another skill/library, non-directory entry, foreign symlink, or mirror modified by user (`detail: "mirror modified by user"`) | **No — never modified or deleted** |
| `broken` | Symlink to `<lib>/skills/<name>`, but target is missing, not a dir, or missing `SKILL.md` | Our unmodified mirror whose files differ from library (`mirror out of date`, `mirror missing files`, `library skill missing`), or an old-style symlink pointing to `<lib>/skills/<name>` (`legacy symlink, needs mirror`) | Yes (re-syncable by `enable` / `doctor --fix` when library skill exists) |

---

## 7. Exit Codes & Error Codes

### Exit Codes

| Exit Code | Meaning |
|---|---|
| `0` | Success (`ok: true`) |
| `1` | Usage error (bad flags, missing required arguments, unknown command, invalid skill name, workspace is not a directory) |
| `2` | Partial / conflicts (`LINK_CONFLICT` during `enable`/`disable`, or unresolved issues reported by `doctor` / `doctor --fix`) |
| `3` | Not found (skill missing from library on `enable`, source path missing on `import`, workspace path does not exist) |
| `4` | Other failure (malformed `.orca-skills.json`, duplicate skill on `import` without `--replace`, `import` safety limit exceeded, I/O error) |

When a multi-skill command encounters multiple error categories, exit code precedence is: `4` > `3` > `1` > `2` > `0`.

### Error Codes

| `errors[].code` | Typical Exit Code | Description |
|---|---|---|
| `USAGE_ERROR` | `1` | Missing command/argument, missing flag value, invalid `--frame` nonce, or flag used with wrong subcommand |
| `UNKNOWN_COMMAND` | `1` | Unrecognized subcommand |
| `UNKNOWN_FLAG` | `1` | Unrecognized CLI option |
| `CONFLICTING_FLAGS` | `1` | `--json` and `--frame` passed together |
| `INVALID_NAME` | `1` | Skill name fails `^[A-Za-z0-9][A-Za-z0-9._-]*$` or contains `/`, `\`, or `..` |
| `INVALID_TAG` | `1` | Tag exceeds 32 Unicode code points, contains comma or control char/newline, or exceeds 20 tags |
| `WORKSPACE_NOT_DIRECTORY` | `1` | `--workspace` points to a non-directory |
| `INVALID_SOURCE` | `1` | `import` source path is not a directory |
| `LINK_CONFLICT` | `2` | Real file/dir or foreign symlink at target path (left untouched) |
| `MISSING_LINK` | `2` | (`doctor`) Skill enabled in record, symlink missing on disk |
| `BROKEN_LINK` | `2` | (`doctor`) Dangling/broken library symlink |
| `UNRECORDED_LINK` | `2` | (`doctor`) Library symlink exists on disk but not in `.orca-skills.json` |
| `SKILL_MISSING_FROM_LIBRARY` | `2` | (`doctor`) Skill enabled in `.orca-skills.json` no longer exists in library |
| `SKILL_NOT_FOUND` | `3` | Requested skill does not exist in `<lib>/skills/<name>/SKILL.md` |
| `SOURCE_NOT_FOUND` | `3` | `import` source path does not exist |
| `WORKSPACE_NOT_FOUND` | `3` | `--workspace` path does not exist |
| `SKILL_ALREADY_EXISTS` | `4` | `import` target already exists and `--replace` was not passed |
| `MISSING_SKILL_MD` | `4` | `import` source folder does not contain `SKILL.md` |
| `IMPORT_SAME_PATH` | `4` | `import` source and destination resolve to the same directory |
| `SYMLINK_ESCAPE` | `4` | `import` source contains a symlink resolving outside the source directory |
| `IMPORT_TOO_MANY_FILES` | `4` | `import` source contains more than 2000 files |
| `IMPORT_TOO_LARGE` | `4` | `import` source exceeds 50 MiB total file size |
| `UNSUPPORTED_FILE_TYPE` | `4` | `import` source contains special files (FIFO/socket/device) |
| `INVALID_RECORD` | `4` | `.orca-skills.json` contains malformed JSON or wrong schema |
| `INVALID_META` | `4` | `<lib>/meta.json` contains malformed JSON or wrong schema |
| `INVALID_REGISTRY` | `4` | `<lib>/workspaces.json` contains malformed JSON or wrong schema |
| `REMOVE_BLOCKED` | `4` | `remove` stopped before touching the library because cleanup failed in one or more workspaces (e.g. `mirror modified by user`) |
| `RECORD_READ_ERROR` | `4` | Failed reading `.orca-skills.json` |
| `WORKSPACE_ACCESS_ERROR` | `4` | Cannot access/resolve workspace directory |
| `GIT_EXCLUDE_ERROR` | `4` | Failed updating git `info/exclude` |
| `IO_ERROR` | `4` | Filesystem operation failed |
| `INTERNAL_ERROR` | `4` | Unexpected runtime error |
