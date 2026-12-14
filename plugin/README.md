# Skill Sync

Orca `trusted-worker` plugin that turns shared skills on or off for the focused workspace.

The worker runs on your desktop client. It starts your local `orca` command (never a shell), opens a
short-lived terminal in the workspace, runs the server's `orca-skill` CLI
([protocol](../docs/cli-protocol.md)), reads the reply and closes the terminal.

## Settings

| Setting | When to set it |
|---|---|
| Server environment | More than one server is saved in `orca environment list`. |
| Orca CLI path | The local `orca` (`orca.exe` on Windows) is not found automatically. |
| Server orca-skill path | orca-skill is not at `~/.orca-skill-library/bin/orca-skill`. |

## Requests

`skills.target`, `skills.list`, `skills.enable {names}`, `skills.disable {names}`,
`skills.doctor {fix?}`; types in [`src/protocol.ts`](./src/protocol.ts).

## Limits

- The server shell must be bash or zsh; workspaces in Windows folders are refused.
- A terminal keeps about 2000 lines (256 KB). A `list` reply holds roughly 80 skills with long
  (600-character) descriptions, or 160 with short ones; beyond that it fails with `output_truncated`.

## Check

```sh
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
node scripts/e2e-local.mjs   # on the server: drives the real `orca` CLI against temp folders
```
