# Skill Loadout

在 Orca 侧边栏里按 Bot、按项目开关 skill（Bot 对话和项目对话都支持）：**Claude Code、Codex、Antigravity、CodeBuddy 共用一套 skill 库**，
叠层按钮为当前 Workspace 所在机器上检测到的智能体启用 skill。⋯ 菜单里的「显示所有智能体」可切换并记住偏好。单独启用的智能体始终在对应卡片上显示。未检测到智能体或使用旧版 CLI 时显示全部四个。界面语言跟随 Orca：Orca 为中文时显示中文，否则显示英文。

Works in Orca Bot chats and project chats. Turn shared skills on or off for each Bot or project, for Claude Code, Codex, Antigravity and CodeBuddy at once.
The panel follows Orca's language: Chinese when Orca is set to Chinese, English otherwise.

## 功能

- 点「查看」选择要导入的本地 skill，导入后保留原智能体和作用范围，原件进回收站
- 从 ＋ 进入「导入本地 skill」可取消忽略，地球旁的断链按钮可撤销该 skill 导入的全局链接
- 每个 Bot、每个项目（worktree）各有一套开关，也可以只给指定的智能体启用。在 Bot 里 Claude Code、Codex、Antigravity 共用同一个 skill 文件夹，点任意一个，三个一起开关
- 查找框按名称、显示名、说明过滤库里的 skill
- 按分类管理 skill，整类设为"全局"后对所有项目生效；其中某一个可以单独关掉（卡片上的电源按钮），分类里其他的不变，随时能恢复全局
- 面板右上角 ＋ 搜索 skills.sh 目录或从公开 GitHub 仓库检测并安装 skill（输入搜索词时会将关键词发送到 `skills.sh`）
- 删除的 skill 进回收站，可以还原；你改过的副本在关闭或删除前会先问你怎么处理
- 远程 Linux 服务器、Linux 本机和 Windows 本机 Workspace 都支持
- 开关后，新对话一定生效，已打开的通常要重开

## 已知限制 / Known limitations

- 只适配 Claude Code、Codex、Antigravity、CodeBuddy 四个智能体，其他智能体还没有适配。Four agents only for now.
- 没有在 macOS 上测试过。已测试：Linux 本机、Windows 本机；远程 Linux 服务器在之前的版本测过，1.3 没有重新实测。macOS is untested. Remote Linux servers were tested with earlier versions, not again with 1.3.
- 1.3 没有人工实测：远程服务器上的项目（从任何电脑连接）、Windows 上用中文输入法打字（自动化测试已通过）。Not tested by hand in 1.3: projects on a remote server (from any computer), and Chinese input methods on Windows.
- skills.sh 搜索用的是未公开的接口，失效时仍可贴 GitHub 链接安装。The skills.sh search API is undocumented.
- 只能从公开 GitHub 仓库安装，装好的 skill 暂不会自动检查新版本。GitHub installs only; no update-from-source yet.
- Linux 上 `.claude/skills` 和 `.codebuddy/skills` 是指向库的软链接，在里面改文件等于改库，所有用到它的 Workspace 都会变；其余目录是独立副本。On Linux, editing files under `.claude/skills` or `.codebuddy/skills` edits the shared library.

## 安装后还要做什么

- **Windows 本机 Workspace**：装好即可用（插件自带 CLI），需要本机有 Node.js 20+。
- **Linux Workspace（远程服务器或 Linux 本机）**：先在 Workspace 所在的机器上安装 `orca-skill` 命令行工具（需要 Node.js 20+）：

  ```sh
  git clone https://github.com/klaycuwy/skill-loadout.git ~/skill-loadout
  bash ~/skill-loadout/scripts/install-server.sh
  ```

  插件更新后，这个命令行工具要自己更新：在同一台机器上执行 `cd ~/skill-loadout && git pull && bash scripts/install-server.sh`。

skill 库在 `~/.orca-skill-library/skills/`（Windows 为 `%USERPROFILE%\.orca-skill-library\skills\`），
每个 skill 一个文件夹，里面要有 `SKILL.md`。完整说明见
[安装与使用](https://github.com/klaycuwy/skill-loadout/blob/main/docs/INSTALL.md)。

## 权限

这是"完全访问"类插件（`trusted-worker`）：它在你的电脑上运行自己的代码，用来调用本机 `orca` 命令
（远程 Workspace）或本机 Node.js（Windows 本机 Workspace）。它只读写 skill 库、各 Workspace 里的
`.claude/skills`、`.agents/skills`、`.agent/skills`、`.codebuddy/skills` 和 `.orca-skills.json`，
以及你设为全局的分类对应的用户级 skill 目录。
联网只有两处：在 ＋ 框里输入搜索词时把关键词发给 `skills.sh`，安装时从 GitHub 下载仓库。插件不收集任何使用数据。

---

## How it works (for developers)

The worker runs on your desktop client and picks one of two execution paths:

- **Linux workspace, remote or on this computer** (macOS untested): it starts your local `orca` command (never a shell), opens
  a short-lived terminal in the workspace with `orca terminal create`, runs that machine's
  `orca-skill` CLI ([protocol](https://github.com/klaycuwy/skill-loadout/blob/main/docs/cli-protocol.md)) with `--frame <nonce> --gzip`, reads the
  reply with `orca terminal read --cursor/--limit`, and closes the tab with
  `orca terminal close --terminal <handle> --tab`.
- **Local Windows workspace**: it invokes the CLI copy shipped in this folder (`cli/orca-skill.mjs`,
  built from `cli/src/` and kept identical to the repository's `cli/orca-skill.mjs` by `scripts/bundle-cli.mjs`) directly with
  `--json` (quick commands such as `list`/`enable`/`disable`/`tags`/`global`/`doctor`/`remove`/`trash`
  run in the worker process; `install` runs in a Node child process). No terminal tab and no shell
  are used. Node.js 20+ is required on the local machine.

## Settings

| Setting | When to set it |
|---|---|
| Server environment | More than one server is saved in `orca environment list`. |
| Orca CLI path | The local `orca` (`orca.exe` on Windows) is not found automatically. When empty, `ORCA_CLI_COMMAND` is tried next, then `PATH` and the default install location. |
| Server orca-skill path | orca-skill is not at `~/.orca-skill-library/bin/orca-skill`. The manifest default is that literal path; clearing the setting also falls back to it. A leading `~/` or `$HOME/` is expanded by the server shell. |
| Plugin repo path | Development installs only: the local `skill-loadout` git clone is not found automatically (used for self-update and as a fallback CLI location). |

## Requests

The worker declares 23 panel requests (types in [`src/protocol.ts`](./src/protocol.ts)):

`skills.target`, `skills.list`, `skills.enable {names, modified?, workspaceId?}`,
`skills.disable {names, modified?, workspaceId?}`, `skills.setAgents {name, agents, modified?, workspaceId?}`,
`skills.resolveGlobal {name, modified, workspaceId?}`,
`skills.globalSkill {name, on, modified?, workspaceId?}`, `skills.discover`, `skills.local`, `skills.resync`,
`skills.setGlobalCategory {category, global, workspaceId?}`, `skills.doctor {fix?, modified?, workspaceId?}`,
`skills.setTags {name, tags, workspaceId?}`, `skills.remove {name, dryRun?, modified?, workspaceId?}`,
`skills.trashList {workspaceId?}`, `skills.trashRestore {id, replace?, workspaceId?}`,
`skills.trashDelete {id, workspaceId?}`, `skills.trashEmpty {workspaceId?}`,
`skills.installScan {url, workspaceId?}`,
`skills.install {token, names, replace?, workspaceId?}`, `skills.search {query}`, `plugin.info`, `plugin.checkUpdate`, `plugin.update`.

- `skills.enable` and `skills.resolveGlobal` also take `modified: "restore"` (the card's **Restore library version**).
- `modified` is `"trash"` or `"keep"`: the user's choice for copies they edited. Without it the CLI changes nothing and
  answers `MIRROR_MODIFIED` (or `REMOVE_BLOCKED` with a `modified` list), and the card asks.
- `skills.search` runs directly in the plugin worker via `fetch` against `https://skills.sh/api/search` (overridable with `ORCA_SKILL_SKILLSSH_BASE` for tests) and never invokes the server CLI or a terminal. Third-party privacy note: typed non-URL queries in the **＋** box are sent to `skills.sh`.

- Library-level requests (`setTags`, `setGlobalCategory`, `remove`, `doctor`, `installScan`,
  `install`, and all `trash*` requests) also carry the `workspaceId` shown in the panel; if the
  focused workspace has changed since the list was loaded, the worker refuses the request with
  `WORKSPACE_CHANGED` and changes nothing.
- When the CLI fails at the top level (no usable per-item arrays, e.g. `WORKSPACE_NOT_FOUND`,
  `INVALID_RECORD`, `INVALID_META`), the worker sends only `error` and does not pass `result` to
  the panel. Per-item failures that still describe what happened may include `result` as well.

## Self-update

`plugin.info` reports `{ selfUpdate, version }`. A copy Orca installed from its plugin catalog (or a
folder) is not inside a git clone: `selfUpdate` is false, the panel shows only the version, and
`plugin.checkUpdate` / `plugin.update` refuse with `plugin_managed_by_orca`. Orca updates it.

For a development install (`orca plugin dev load ./plugin` from a clone),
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
orca plugin test . --json   # includes a check that cli/orca-skill.mjs matches ../cli/orca-skill.mjs
node ../scripts/bundle-cli.mjs   # after editing ../cli/src/
node scripts/ui-check.mjs    # real Chrome: input methods, keyboard focus, no overflow at 250/320/480 px
node scripts/e2e-windows.mjs # local Windows execution path, in temporary folders (runs on Linux too)
# store images: render the panel previews in both languages and themes, then build the pictures
node scripts/preview.mjs && node scripts/preview.mjs --theme light
node scripts/preview.mjs --lang en && node scripts/preview.mjs --lang en --theme light
node scripts/store-images.mjs   # assets/store/* (English: catalog and README.md), ../docs/images/zh-CN/* (README.zh-CN.md)
node scripts/e2e-local.mjs   # on the server: drives the real `orca` CLI against temp folders
```
