# Skill Loadout 插件：方案

状态：已发布，已上架 Orca 社区插件目录（当前版本 v1.3.0）。本文是设计记录，现在的行为以 README、INSTALL.md 和 cli-protocol.md 为准。

## 目标

在 Orca 中，同一个工作区里的 Claude Code、Codex、Antigravity、CodeBuddy 使用同一套 skill；
在侧边栏面板里开关某个 skill，四个智能体同步生效；只作用于该工作区，不影响其他工作区/项目，
也不影响用户本地电脑。

## 环境事实（已核实）

- 用户在本地电脑开 Orca 客户端，与服务器 `my-server`（Linux，Orca 1.4.308）配对。
  项目文件、智能体都在服务器上；本地客户端只负责显示。
- Orca 文档（`docs/reference/plugin-authoring.md`）：插件 worker **总是运行在桌面客户端那台机器上**，
  即使工作区在配对的 `runtime:<environment>` 主机上。→ 插件必须装在用户本地客户端，
  且 worker **不能直接读写服务器文件**。
- worker 可通过 `terminal.create({ workspaceId, command })` 在拥有该工作区的主机上开终端执行命令，
  用 `terminal.read` 读输出（最多 2000 行纯文本），`terminal.close` 关闭自己开的终端。
- 各智能体的项目级 skill 目录：

  | 智能体 | 项目级目录 |
  |---|---|
  | Claude Code | `.claude/skills/` |
  | Codex | `.agents/skills/`（官方文档） |
  | Antigravity | `.agents/skills/`（新默认；旧 `.agent/skills` 兼容） |
  | CodeBuddy | `.codebuddy/skills/`（2026-12-14 已实测：`codebuddy -p` 能发现该目录下指向外部的软链接 skill，路径含空格也可） |

- 用户级目录（`~/.claude/skills`、`~/.agents/skills`、`~/.codebuddy/skills`、`~/.codex/skills`）对所有项目生效，
  插件无法按项目关闭其中的 skill。保留现有全局 skill：Orca 的 `orca-cli`、`orca-computer-use`、
  `orchestration`，`~/.claude/skills/synced/`（Claude 桌面同步），Codex 的 `.system`。

## 架构：服务器端 CLI + 本地界面插件

```
本地电脑 (Orca 客户端)                        服务器
┌────────────────────────┐               ┌──────────────────────────────────┐
│ 插件「Skill Loadout」    │               │ ~/.orca-skill-library/            │
│  ├ 侧边栏面板：开关列表   │  terminal.create│   ├ skills/<名字>/SKILL.md (仓库) │
│  └ worker              ─┼──────────────→│   └ bin/orca-skill  (CLI)         │
│     只传话，不碰文件       │ ←─terminal.read─┼─                                 │
└────────────────────────┘               │ <工作区>/.orca-skills.json  开关记录 │
                                         │ <工作区>/.claude/skills/X    → 链接 │
                                         │ <工作区>/.agents/skills/X    → 链接 │
                                         │ <工作区>/.codebuddy/skills/X → 链接 │
                                         └──────────────────────────────────┘
```

### 1. 服务器端 CLI `orca-skill`（Node.js 20+，零依赖）

> 以下命令表是 2026-12-14 的初版设计记录；当前实现已扩展到 11 个命令（`list`、`enable`、`disable`、`global`、`import`、`install`、`doctor`、`tags`、`remove`、`trash`、`resync`），并支持按 Agent 启用、全局分类、软链接与硬链接镜像、Skill 回收站、Windows 本机工作区直接调用和服务器↔Windows 双向同步，详见 `docs/cli-protocol.md`。

| 命令 | 作用 |
|---|---|
| `list` | 列出仓库全部 skill 及在当前工作区的开关状态 |
| `enable <名字>` | 在 3 个项目级目录建指向仓库的软链接，更新 `.orca-skills.json` |
| `disable <名字>` | 删除这些链接（仓库本体不动） |
| `import <路径>` | 把下载好的 skill 放进仓库 |
| `doctor` | 检查坏链接、同名冲突、记录与实际链接不一致 |

规则：
- 作用范围 = 当前工作区目录（cwd 或 `--workspace <path>`）。**每个工作区单独记录**。
- 只删除指向仓库的链接；同名真实文件夹只报冲突，不覆盖、不删除。
- 不改 `.gitignore`；需要忽略时写 `.git/info/exclude`（仅本机）。
- 机器可读输出：短行 + 起止标记（含随机 nonce），避免终端换行截断；面向插件的模式下每行限长或 base64 分块。
- 智能体也可直接调用（"帮我开启 X skill"）。

### 2. 本地插件（Orca `worker-panel` 模板，`trusted-worker`）

- 面板（components TSX）：当前工作区的 skill 列表 + 开关 + 刷新 + 错误提示。
- worker：`workspace.readContext` → `workspace.list` 取 `path`/`hostId` → `terminal.create` 执行 `orca-skill …`
  → 轮询 `terminal.read` 直到结束标记 → 解析 → `terminal.close` → 返回面板。超时与失败处理。
- 权限：`workspace:read`、`terminal:send`、`terminal:read`、`storage:own`。
- `engines.orca` ≥ 1.4.259（按实际用到的 API 定）。

### 生效与边界

- 同一工作区内四个智能体读同一份链接 → 同步。
- 记录与链接都在工作区目录内 → 一个工作区的开关不影响其他工作区和本地电脑（文件内容不完全隔离：软链接目录里的编辑等于改库，见 INSTALL）。
- 开关后新对话一定生效；已开着的对话大多要重开。

## 风险与退路

最大风险：本地插件经 `terminal.create` 在配对服务器工作区执行命令并读回输出，文档支持但未在本环境实测。
→ T0 先验证。走不通时退路：(1) 智能体/终端直接用 `orca-skill`；(2) 面板只显示要执行的命令供复制。

## 交付方式

代码在本仓库；推到用户 GitHub；本地用 `orca plugin install <owner/repo>` 安装，或 clone 后 `orca plugin dev load`。
服务器端 CLI 用安装脚本装到 `~/.orca-skill-library/bin/`。

## 已拍板的决定（2026-12-14）

- 开关记录按**工作区**单独保存（每个工作区一个 `.orca-skills.json`）。
- 代码推到用户 GitHub 私有仓库 `klaycuwy/skill-loadout`（原名 `orca-skill-sync`）；本地 clone 后 `orca plugin dev load` 或 `orca plugin install`。
- 服务器上 Codex 未登录：T4 中 Codex 只做 `.agents/skills/` 链接静态核验（与 Antigravity 共用目录），不做新对话实测。
- 任务分配按「分拣大师」方案：T0-a、T1 → antigravity / gemini-4-neon / high；T2 → claude / claude-sonnet-5-5 / high；
  T3 → antigravity / gemini-4-hydrogen / medium；T5 → codebuddy（默认 workbuddy 模型）；T0-b、T4 由协调者与用户完成。

## T0-b 实测结论（2026-12-14）：改走本地 `orca` CLI

- 用户本地是 Windows（`C:\Users\alice\...`，PowerShell），本地 Orca 保存的服务器环境：名称 `my-server`，
  id `07275649-590d-4845-b861-a9623e026425`，`ws://my-server:6768`。
- 插件 host API 在本地客户端**看不到**服务器工作区：`workspace.readContext` 返回服务器工作区 id
  `429bc7e6-4094-491c-b608-ec89900df349::/home/alice/orca/projects/orca skill`，但 `workspace.list` 只有 9 个
  `host=local` 的本地工作区；`terminal.create` 用该 id 报 `action_failed: no workspace has this id`。
- 用户在本地 PowerShell 手动验证通过：`orca terminal create --environment my-server --worktree "path:<服务器路径>" --command ... --json`
  → `orca terminal read --environment ... --terminal <handle> --json`（`result.terminal.tail` 含命令输出）
  → `orca terminal close --environment ... --terminal <handle>`。
- **因此插件 worker 改为在本地用 Node `child_process` 调用本地 `orca` CLI（带 `--environment`）**，不再依赖
  `terminal.create`/`terminal.read` host API。插件权限可缩减为 `workspace:read`、`storage:own`、`settings:own`
  （trusted-worker 本身即可启动子进程）。

## 任务清单

| # | 任务 | 难度 | 依赖 | 备注 |
|---|---|---|---|---|
| T0 | 技术验证：本地插件在服务器工作区开终端→执行→读输出→关终端 | 中，风险最高 | — | 需用户在本地客户端加载插件、批准权限 |
| T1 | 服务器端 `orca-skill` CLI + 单元测试 | 中 | — | 可与 T0 并行 |
| T2 | 插件 worker：识别工作区、远程执行、输出解析、超时/错误处理 | 中偏高 | T0、T1 | |
| T3 | 插件侧边栏面板（TSX） | 低到中 | T2 接口 | |
| T4 | 端到端验收：四个智能体新对话能看到 skill，其他工作区看不到 | 中 | T1–T3 | 需用户在本地客户端配合 |
| T5 | 安装说明与安装脚本（服务器 CLI、本地插件） | 低 | T1–T3 | |

## T4 验收结果（2026-12-14）

- 在 `main` 工作区开启测试 skill `osk-demo` 后，新开对话询问 skill 中的暗号：
  Claude Code ✅、CodeBuddy ✅、Antigravity ✅（改用硬链接镜像后）；另一工作区 `t1-cli` 的 Antigravity 答不出 ✅（隔离）。
  Codex 未登录，仅核验 `.agents/skills/` 下为真实目录 + 硬链接。
- 关闭后三个目录清空、`.orca-skills.json` 记录清空、库中原件保留、`git status` 干净 ✅。
- 发现：Antigravity 不跟随软链接（目录软链接、`SKILL.md` 软链接都不认），认真实文件和硬链接。
  因此 `.agents/skills` 采用「真实目录 + 硬链接」镜像模式（标记文件 `.orca-skill-managed.json`），`.claude/skills`、`.codebuddy/skills` 仍用软链接。
- 另：Antigravity 也读旧目录 `.agent/skills`（Codex 不读），可用于「只给 Antigravity」；「只给 Codex」待 Codex 登录后实测。

## 当前进度（2026-12-16，v1.0.0）

已完成并推到 main：
- v0.2：分类（每个 skill 一个 Skills-Manager 式分类）、删除（移到 `~/.orca-skill-library/.trash`）、「更新插件」自更新。
- v0.3（T7）：按 Agent 单独安装（Claude `.claude/skills`、Antigravity 独占 `.agent/skills`、CodeBuddy `.codebuddy/skills`、Codex `.agents/skills`；Codex 开 ⇒ Antigravity 也开）；全局分类（`meta.json` 的 `globalCategories`，装到服务器 `~/.claude/skills`、`~/.codebuddy/skills`、`~/.agents/skills`，只动自己的条目）。实测：各 Agent 可见性正确、全局开/关干净、Orca 自带全局 skill 未受影响。
- v0.4（T8）：面板改为自定义 HTML 面板（`src/panel.ts` + `src/ui/*`），Agent 用官方 logo 按钮（logo 内嵌为 data URI，来源见 `plugin/assets/agents/SOURCES.md`）；分类按钮带 🌐 设全局；选中分类再点不取消；更新分两步（检查 → 有新版才出现 ⬇）。
- v0.4.1：每个分类固定颜色（按编号 00–09，见 `CATEGORY_COLORS`）。
- v0.4.2：修复切换到同名工作区（都叫 main）后面板仍显示上一个项目的 skill：`workspace.changed` 判断没变时也向 worker 确认真实 workspaceId；鼠标移回面板时再检查一次。
- v0.4.3：更新按钮不再显示落后几个提交（更新总是直接到最新版），只显示 ⬇ 图标，提示「更新到最新版」。
- v0.4.4：「全部」里已启用的 skill（任一 Agent 开着，或属于全局分类）排在前面，未启用的在后；顺序只在刷新/切换工作区时重排，点开关时卡片不跳。分类页保持原顺序。
- v0.4.5：分类页也按启用优先排序（与「全部」同一顺序）。
- v0.4.6：切换更快、不再空转刷新。面板按工作区缓存列表（存在插件 storage，最多 30 个），切过去立刻显示缓存，再后台刷新；切走时取消旧工作区的加载。`workspace.changed` 一律只做 id 检查（`skills.target` 不再起任何 CLI 进程），id 真变了才加载。worker 缓存 `orca environment list`（10 分钟，只缓存唯一一个环境的结果）；关终端放到后台，不拖住结果。开关乐观更新：一点就改并立即重排，失败回滚。
- v0.4.7：`orca-skill --frame … --gzip` 回包先 gzip 再 base64（list 522 行 → 107 行），插件按 gzip 文件头自动识别。有缓存时切过去后台刷新不锁面板（`revalidating`，只在标题栏转圈），开始任何操作都会取消这次后台刷新。worker 日志记录每次 `orca` 调用和每个请求的耗时（`orca plugin logs skill-sync`）。
- v0.4.8：后台刷新被操作取消后，等操作完成会自动补一次后台刷新，免得其余 skill 一直停在缓存。
- v0.4.9：关终端改用 `orca terminal close --tab`。之前只关 pane，配对客户端上会留下空的 skill-sync 标签页，还一直提示“正在重新连接终端”。
- v0.5.0：Skill 回收站（CLI `trash list|restore|delete|empty` 与面板回收站抽屉/还原/覆盖/清空）、服务器↔Windows 双向同步脚本（`sync-from-server` / `sync-to-server`）、Windows 本机工作区直接调用（快速命令同进程执行，无需终端标签页）、面板内分类选择器/移动分类与「已启用 / 未启用」分区。
- v1.0.0：发布前终审修复：严格校验保留 skill 名与 `.orca-skills.json` 非法键，安装链接拒绝解码后含 `/` 的路径并校验扫描目录位于下载内容内；镜像校验忽略工具缓存文件，并支持库文件原地编辑再替换后仍识别硬链接镜像；目标目录别名只通过主目录管理并在结果中标记 `shared`；多 worktree 共享 `info/exclude` 时保留其他 worktree 仍在用的条目；`global set/sync` 只清理所有全局目录都链接成功的 skill 且跳过 home 工作区；`remove` 全量只读预检、`remove`/`trash restore` 提前校验 `meta.json`，`import --replace` 自动重同步镜像；插件库级操作校验 `workspaceId`（`WORKSPACE_CHANGED`）、CLI 顶层失败只回传错误，自更新仅从 `origin` 且当前分支必须跟踪 `origin`、不再从当前目录向上查找插件仓库；同步脚本硬化（`--add-only`、覆盖时打印回收站路径、服务器地址校验、`--identity` 支持 `~\`、中断清理临时目录/打印远端残留路径等）。
- v1.1.0：为上架 Orca 插件市场做准备：插件 ID 由 `skill-sync` 改为 `skill-loadout`（市场 ID `klaycuwy.skill-loadout`），远程终端标签页同步改名（仍会清理旧名 `skill-sync` 的残留标签页）；插件自带一份 CLI（`plugin/cli/orca-skill.mjs`，由 `scripts/bundle-cli.mjs` 从 `cli/orca-skill.mjs` 复制，插件测试校验两者一致），Windows 本机工作区优先使用它；从插件市场安装时隐藏面板自更新（由 Orca 自动更新），只显示版本号；新增 MIT 许可证。

界面预览：`node plugin/scripts/preview.mjs` 生成 `plugin/.preview/*.png`（headless Chrome，深/浅色）。
服务器现状：没有全局分类；主工作区没有开启任何 skill；仓库 16 个 skill。
用户偏好：界面能用图标就不用文字；回复用中文；能自己测的不要让用户测。
