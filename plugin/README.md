# Skill Loadout

Orca `trusted-worker` plugin (current release v1.0.0) that turns shared skills on or off for the
focused workspace.

The worker runs on your desktop client and picks one of two execution paths:

- **Remote Linux/macOS server workspace**: it starts your local `orca` command (never a shell), opens
  a short-lived terminal in the workspace with `orca terminal create`, runs the server's
  `orca-skill` CLI ([protocol](../docs/cli-protocol.md)) with `--frame <nonce> --gzip`, reads the
  reply with `orca terminal read --cursor/--limit`, and closes the tab with
  `orca terminal close --terminal <handle> --tab`.
- **Local Windows workspace**: it invokes this repository's `cli/orca-skill.mjs` directly with
  `--json` (quick commands such as `list`/`enable`/`disable`/`tags`/`global`/`doctor`/`remove`/`trash`
  run in the worker process; `install` runs in a Node child process). No terminal tab and no shell
  are used. Node.js 20+ is required on the local machine.

## Settings

| Setting | When to set it |
|---|---|
| Server environment | More than one server is saved in `orca environment list`. |
| Orca CLI path | The local `orca` (`orca.exe` on Windows) is not found automatically. When empty, `ORCA_CLI_COMMAND` is tried next, then `PATH` and the default install location. |
| Server orca-skill path | orca-skill is not at `~/.orca-skill-library/bin/orca-skill`. The manifest default is that literal path; clearing the setting also falls back to it. A leading `~/` or `$HOME/` is expanded by the server shell. |
| Plugin repo path | The local `skill-loadout` git clone is not found automatically (used for local Windows CLI lookup and self-update). |

## Requests

The worker declares 17 panel requests (types in [`src/protocol.ts`](./src/protocol.ts)):

`skills.target`, `skills.list`, `skills.enable {names, workspaceId?}`,
`skills.disable {names, workspaceId?}`, `skills.setAgents {name, agents, workspaceId?}`,
`skills.setGlobalCategory {category, global, workspaceId?}`, `skills.doctor {fix?, workspaceId?}`,
`skills.setTags {name, tags, workspaceId?}`, `skills.remove {name, dryRun?, workspaceId?}`,
`skills.trashList {workspaceId?}`, `skills.trashRestore {id, replace?, workspaceId?}`,
`skills.trashDelete {id, workspaceId?}`, `skills.trashEmpty {workspaceId?}`,
`skills.installScan {url, workspaceId?}`,
`skills.install {token, names, replace?, workspaceId?}`, `plugin.checkUpdate`, `plugin.update`.

- Library-level requests (`setTags`, `setGlobalCategory`, `remove`, `doctor`, `installScan`,
  `install`, and all `trash*` requests) also carry the `workspaceId` shown in the panel; if the
  focused workspace has changed since the list was loaded, the worker refuses the request with
  `WORKSPACE_CHANGED` and changes nothing.
- When the CLI fails at the top level (no usable per-item arrays, e.g. `WORKSPACE_NOT_FOUND`,
  `INVALID_RECORD`, `INVALID_META`), the worker sends only `error` and does not pass `result` to
  the panel. Per-item failures that still describe what happened may include `result` as well.

## Self-update

`plugin.checkUpdate` / `plugin.update` use local `git`. The repository root is found from the
`Plugin repo path` setting, by walking up from the plugin module directory, then
`%USERPROFILE%\skill-loadout` / `~/skill-loadout` (with fallback to legacy `orca-skill-sync`); `process.cwd()` is never searched.

- The `origin` remote must be a `skill-loadout` (or legacy `orca-skill-sync`) URL, otherwise `plugin_repo_mismatch`.
- The current branch must not be detached and its upstream remote must be `origin`, otherwise
  `plugin_repo_upstream_mismatch`.
- Updates only fetch/pull from `origin` (`git pull --ff-only origin <tracked remote branch>`).
- Local changes -> `plugin_repo_dirty`; local commits ahead -> `plugin_repo_diverged`; missing git ->
  `git_not_found`; other git failures -> `git_failed`.

## Limits

- The remote server shell must be bash or zsh. Local workspaces (including Windows) are supported;
  only remote Windows server workspaces are refused (`unsupported_workspace`).
- A remote terminal keeps about 2000 lines (256 KB). A `list` reply holds roughly 80 skills with long
  (600-character) descriptions, or 160 with short ones; beyond that it fails with `output_truncated`.
- `ORCA_CLI_COMMAND` can name the local `orca` executable when `Orca CLI path` is empty (a full path,
  or a command name looked up on `PATH`). `ORCA_SKILL_LIBRARY` overrides the local library root used
  for `<library>/bin/orca-skill.mjs` discovery.

## Check

```sh
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
node scripts/e2e-local.mjs   # on the server: drives the real `orca` CLI against temp folders
```
