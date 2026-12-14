# `orca-skill` CLI & Plugin Protocol Specification

Version: `0.1.0`  
Runtime: Node.js 24+ (ESM, zero third-party dependencies)  
Source: `cli/orca-skill.mjs` (installed on server as `~/.orca-skill-library/bin/orca-skill`)

---

## 1. Overview & Configuration

`orca-skill` manages workspace-scoped symlinks from a shared server-side skill library into each AI coding agent's project-level skill folder.

### Library Root
- Environment variable: `ORCA_SKILL_LIBRARY`
- Optional CLI override: `--library <path>`
- Default: `~/.orca-skill-library`
- Layout:
  - `<lib>/skills/<name>/SKILL.md` — canonical skill directories (never scanned directly by agents)
  - `<lib>/.trash/<name>-<timestamp>` — backups moved here by `import --replace`
  - `<lib>/bin/orca-skill` — installed executable (installed separately by T5)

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

| `id` | `dir` | Agents |
|---|---|---|
| `claude` | `.claude/skills` | Claude Code |
| `agents` | `.agents/skills` | Codex, Antigravity |
| `codebuddy` | `.codebuddy/skills` | CodeBuddy |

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
- Only paths of symlinks owned by `orca-skill` (plus `.orca-skills.json`) are listed; conflicted user directories/files are never excluded.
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
Lists every valid skill in `<lib>/skills/<name>/` (containing `SKILL.md`) with parsed YAML frontmatter `name`/`description` (missing or malformed frontmatter is tolerated), enabled state per `.orca-skills.json`, and per-target link status. Also lists enabled record entries whose skill is no longer present in the library (`missingFromLibrary`).

#### `enable <name...>`
```sh
orca-skill enable <name...> [--workspace <path>] [--json | --frame <nonce>]
```
Validates each `<name>` and checks `<lib>/skills/<name>/SKILL.md` exists. For each target folder:
- Creates parent directories (`mkdir -p`) as needed.
- Absent → creates symlink with **absolute** target `<lib>/skills/<name>`.
- Already our symlink → no-op (`action: "unchanged"`).
- Existing real file/dir or foreign symlink → reports `conflict` (`LINK_CONFLICT`), never modifies it.

Adds `<name>` to `.orca-skills.json` and updates git `info/exclude`. Idempotent.

#### `disable <name...>`
```sh
orca-skill disable <name...> [--workspace <path>] [--json | --frame <nonce>]
```
Removes **only** symlinks whose target resolves to `<lib>/skills/<name>` (including dangling symlinks pointing to `<lib>/skills/<name>`). Leaves real directories, regular files, and foreign symlinks untouched and reports them as `skipped_conflict` (`LINK_CONFLICT`). Removes `<name>` from `.orca-skills.json` and updates git `info/exclude`. Never deletes anything inside `<lib>`. Idempotent.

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
- Missing links for enabled skills (`missing_link`)
- Broken library symlinks (`broken_link`)
- Conflicts on enabled skills (`conflict`)
- Library symlinks present on disk but not listed in `.orca-skills.json` (`unrecorded_link`)
- Record entries missing from the library (`missing_from_library`)

With `--fix`, only creates missing links for valid enabled skills and removes unrecorded/broken library symlinks; **never** modifies conflicts (real dirs/files or foreign symlinks) and never deletes user project-local skills. Regenerates git `info/exclude`.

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

> Note: Always pass `--workspace` and `--frame` **before** `--`, and pass skill names after `--` so even malformed names starting with `-` are never misinterpreted as flags.

---

## 5. JSON Result Shapes

### Common Envelope
Every JSON output (both `--json` and `--frame`) contains:

```ts
interface BaseResult {
  ok: boolean;
  command: 'list' | 'enable' | 'disable' | 'import' | 'doctor' | string | null;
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
  agents: string[];
}

interface LinkInfo {
  status: 'linked' | 'missing' | 'conflict' | 'broken';
  path: string;
  action?: 'created' | 'unchanged' | 'removed' | 'absent' | 'conflict' | 'skipped_conflict' | 'error';
  target?: string;
  detail?: string;
}
```

### `list`
```json
{
  "ok": true,
  "command": "list",
  "workspace": "/abs/workspace",
  "library": "/abs/library",
  "targets": [
    { "id": "claude", "dir": ".claude/skills", "agents": ["Claude Code"] },
    { "id": "agents", "dir": ".agents/skills", "agents": ["Codex", "Antigravity"] },
    { "id": "codebuddy", "dir": ".codebuddy/skills", "agents": ["CodeBuddy"] }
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
      "enabled": true,
      "links": {
        ".claude/skills": { "status": "linked", "path": "/abs/workspace/.claude/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".agents/skills": { "status": "linked", "path": "/abs/workspace/.agents/skills/alpha", "target": "/abs/library/skills/alpha" },
        ".codebuddy/skills": { "status": "linked", "path": "/abs/workspace/.codebuddy/skills/alpha", "target": "/abs/library/skills/alpha" }
      }
    }
  ],
  "missingFromLibrary": [
    {
      "name": "removed-skill",
      "enabled": true,
      "links": {
        ".claude/skills": { "status": "broken", "path": "/abs/workspace/.claude/skills/removed-skill", "target": "/abs/library/skills/removed-skill", "detail": "dangling symlink to library skill" },
        ".agents/skills": { "status": "missing", "path": "/abs/workspace/.agents/skills/removed-skill" },
        ".codebuddy/skills": { "status": "missing", "path": "/abs/workspace/.codebuddy/skills/removed-skill" }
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
      "type": "missing_link",
      "name": "alpha",
      "target": ".claude/skills",
      "path": "/abs/workspace/.claude/skills/alpha",
      "message": "Skill \"alpha\" is enabled in record but link is missing at /abs/workspace/.claude/skills/alpha",
      "fixable": true
    }
  ],
  "fixed": [
    {
      "action": "created_link",
      "name": "alpha",
      "target": ".claude/skills",
      "path": "/abs/workspace/.claude/skills/alpha"
    }
  ],
  "gitExclude": { "updated": false, "path": null, "entries": [] },
  "errors": []
}
```

---

## 6. Link Statuses

| Status | Meaning | Managed by `orca-skill`? |
|---|---|---|
| `linked` | Symlink resolving to `<lib>/skills/<name>` (valid skill dir with `SKILL.md`) | Yes |
| `missing` | No entry at `<workspace>/<target>/<name>` | N/A |
| `conflict` | Existing real directory/file, non-directory parent, or symlink pointing anywhere other than `<lib>/skills/<name>` (including dangling foreign symlinks) | **No — never modified or deleted** |
| `broken` | Symlink whose target is `<lib>/skills/<name>`, but the target is missing, not a directory, or missing `SKILL.md` | Yes |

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
| `RECORD_READ_ERROR` | `4` | Failed reading `.orca-skills.json` |
| `WORKSPACE_ACCESS_ERROR` | `4` | Cannot access/resolve workspace directory |
| `GIT_EXCLUDE_ERROR` | `4` | Failed updating git `info/exclude` |
| `IO_ERROR` | `4` | Filesystem operation failed |
| `INTERNAL_ERROR` | `4` | Unexpected runtime error |
