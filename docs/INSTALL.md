# 安装与使用（Loadout）

Loadout 分两部分：

- **CLI `orca-skill`**：管理 `~/.orca-skill-library/` 共享 skill 库，并在每个工作区里建/删 skill 链接或镜像（Linux/macOS 服务器装在服务器上；Windows 本机插件会自动直接调用仓库里的 `cli/orca-skill.mjs`）。
- **本地 Orca 插件**：装在你电脑的 Orca 客户端里，提供右侧边栏面板。远程服务器工作区通过本地 `orca` 命令执行服务器上的 `orca-skill`；**Windows 本机工作区**直接在本机运行 `cli/orca-skill.mjs` 管理 `%USERPROFILE%\.orca-skill-library`（全部使用硬链接/复制镜像模式，无需管理员权限或开发者模式）。

按下面顺序做一遍即可。命令可以直接复制粘贴。

---

## 一、服务器端：安装 `orca-skill`

1. 登录服务器，在服务器终端里拿到仓库（第一次 clone，之后只 pull）：

   ```sh
   git clone https://github.com/klaycuwy/orca-skill-sync.git ~/orca-skill-sync
   ```

   已经有这个目录时，只执行：

   ```sh
   cd ~/orca-skill-sync && git pull
   ```

2. 运行安装脚本：

   ```sh
   cd ~/orca-skill-sync
   bash scripts/install-server.sh
   ```

   看到类似输出就成功了：

   ```
   Library:   /home/你的用户名/.orca-skill-library
   Installed: /home/你的用户名/.orca-skill-library/bin/orca-skill
   Smoke check: ok (0.1.0)
   ```

   脚本会创建 `~/.orca-skill-library/bin` 和 `~/.orca-skill-library/skills`，把 CLI 复制到 `~/.orca-skill-library/bin/orca-skill`（权限 0755），并检查 Node.js 版本（需要 20 或更新）。重复运行是安全的。

   开发调试时可以改用软链接（仓库里的改动立即生效）：

   ```sh
   bash scripts/install-server.sh --link
   ```

> 如果服务器上的库不在默认位置，先设置 `ORCA_SKILL_LIBRARY` 再运行脚本，例如
> `ORCA_SKILL_LIBRARY=~/my-library bash scripts/install-server.sh`。

---

## 二、把 skill 放进库

库目录是 `~/.orca-skill-library/skills/<名字>/`，每个 skill 一个文件夹，文件夹里必须有 `SKILL.md`。

方式 A，直接复制文件夹：

```sh
mkdir -p ~/.orca-skill-library/skills
cp -r /path/to/my-skill ~/.orca-skill-library/skills/
```

方式 B，用 CLI 导入（会做安全检查，同名时加 `--replace` 覆盖旧版本）：

```sh
~/.orca-skill-library/bin/orca-skill import /path/to/my-skill
~/.orca-skill-library/bin/orca-skill import /path/to/my-skill --replace
```

检查库里有哪些 skill、当前工作区开了哪些：

```sh
~/.orca-skill-library/bin/orca-skill --workspace "/服务器上的/工作区/路径" list
```

**关于全局目录与按智能体启用**：`~/.claude/skills`、`~/.agents/skills`、`~/.codebuddy/skills` 里的 skill 对所有项目都生效。通过 `orca-skill global set "<分类名>" on` 可以把库里某个分类（标签）设为全局分类，自动将属于该分类的 skill 同步到三个全局目录（并从已登记工作区移除重复的项目级链接，绝不修改或删除 Orca 内置的 `orca-cli` 等非本工具托管目录）；其它未设为全局的 skill 仍按工作区独立开关，也可使用 `orca-skill enable <name> --agents claude,antigravity` 仅为选中的智能体启用（仅启用 Antigravity 时写入 `.agent/skills`）。

---

## 三、本地插件（Windows PowerShell）

1. 打开 PowerShell，克隆仓库（第一次），默认放在 `C:\Users\lenovo\orca-skill-sync`：

   ```powershell
   git clone https://github.com/klaycuwy/orca-skill-sync.git C:\Users\lenovo\orca-skill-sync
   ```

   已经有这个目录时，只更新：

   ```powershell
   cd C:\Users\lenovo\orca-skill-sync
   git pull
   ```

2. 以开发插件方式加载 `plugin` 文件夹：

   ```powershell
   cd C:\Users\lenovo\orca-skill-sync
   orca plugin dev load ./plugin --json
   ```

   第一次加载会返回 `approval_required`，并列出插件要的权限（读取工作区、自己的存储与设置），同时打印一条带 `--approve <指纹>` 的命令。确认无误后执行那条命令，例如：

   ```powershell
   orca plugin dev load ./plugin --approve <指纹>
   ```

3. 打开面板：Orca 右侧边栏的面板列表里选 **Loadout**，或直接执行：

   ```powershell
   orca plugin open skill-sync
   ```

4. 以后更新插件：

   ```powershell
   cd C:\Users\lenovo\orca-skill-sync
   git pull
   orca plugin dev reload ./plugin --json
   ```

   如果改了插件清单或权限，需要按提示重新 `--approve` 一次。

---

## 三之二、Windows 本机工作区使用与同步服务器 Skill 库

Loadout 已支持 **Windows 本机工作区**（左侧带 `Local Windows` 标记的项目）：

- **开箱即用**：插件会自动查找你本机仓库里的 `cli\orca-skill.mjs`（或 `%USERPROFILE%\.orca-skill-library\bin\orca-skill.mjs`），在 Windows 本机使用独立的技能库 `%USERPROFILE%\.orca-skill-library\skills\`，所有目标目录均采用安全的硬链接/复制镜像模式，无需管理员权限。
- **可选：安装本机 `orca-skill` 命令**（方便在 PowerShell 直接手动调用）：

  ```powershell
  cd C:\Users\lenovo\orca-skill-sync
  powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1
  ```

- **双向同步 skill 库和分类（服务器 ↔ 本机 Windows）**（使用本机 SSH 连接；不会覆盖对方 `workspaces.json`、`bin/` 和 `.trash/`，自动忽略 `__pycache__` 和纯 CRLF/LF 差异；加 `-Prune` 时也会把被清理的 skill 移入回收站而非直接删除）：

  **从服务器拉取到本机 Windows（Server → Local）：**

  ```powershell
  cd C:\Users\lenovo\orca-skill-sync
  powershell -ExecutionPolicy Bypass -File scripts\sync-from-server.ps1 -Server klaycuwy@100.119.10.86
  ```

  **从本机 Windows 反向推送到服务器（Local → Server）：**

  ```powershell
  cd C:\Users\lenovo\orca-skill-sync
  powershell -ExecutionPolicy Bypass -File scripts\sync-to-server.ps1 -Server klaycuwy@100.119.10.86
  ```

  常用可选参数（双向通用）：
  - `-DryRun`：仅预览会新增/更新哪些 skill，不改动目标端文件
  - `-SyncGlobal`：连同全局分类设置一起同步到目标端 `meta.json`（反向推送到服务器时还会自动运行服务器 `global sync`）
  - `-Prune`：将目标端存在但源端已移除的 skill 移入目标端回收站（`.trash/`）
  - `-AddOnly`（仅 `sync-to-server.ps1`）：只向服务器补充新增 skill，不覆盖服务器上已有的同名 skill

  同步完成后，在 Orca 右侧 **Loadout** 面板点一次 **刷新** 即可看到最新列表。

- **Skill 回收站（本机 Windows 与服务器两端通用）**：
  - 在 Loadout 面板删除（或覆盖安装替换）任意 skill 时，文件不会立即永久销毁，而是连同原分类/元数据移入 `~/.orca-skill-library/.trash/`。
  - 点击面板右上角的 **回收站图标**（有已删除项时会显示数量角标）即可展开回收站抽屉，支持 **一键还原**（同名冲突时可确认覆盖还原）、**永久删除单个** 或 **清空回收站**。
  - 也可在终端通过 CLI 操作：`orca-skill trash list`、`orca-skill trash restore [--replace] <id>`、`orca-skill trash delete <id>`、`orca-skill trash empty`。

---

## 四、使用

1. 在 Orca 里打开服务器上的工作区。**当前聚焦的工作区就是开关的作用范围。**
2. 打开右侧的 **Loadout** 面板，确认顶部显示的是这个工作区，以及「服务器 100.119.10.86」。面板打开时会自动读取列表，之后可以点 **刷新**。
3. 列表里每个 skill 一行，直接拨动它的**开关**即可开启或关闭；状态显示「已同步到 3 个目录」就表示三个智能体都能看到了。点 **体检** 可以检查失效链接、同名冲突等问题，能自动修的会出现 **修复** 按钮。
   不方便用面板时，也可以在服务器终端用下面的命令开关（效果完全相同）：

   ```sh
   ~/.orca-skill-library/bin/orca-skill --workspace "/服务器上的/工作区/路径" enable my-skill
   ~/.orca-skill-library/bin/orca-skill --workspace "/服务器上的/工作区/路径" disable my-skill
   ```

   开关后会在工作区的 `.claude/skills/`（Claude Code）、`.agents/skills/`（Codex、Antigravity）、
   `.codebuddy/skills/`（CodeBuddy）里建立或删除指向库的软链接，库本身不动。
4. **新建对话一定生效**；已经打开的对话大多需要重开。
5. 每个工作区单独记录在它自己的 `.orca-skills.json` 里，工作区之间、项目之间、你的本地电脑互不影响。

---

## 五、插件设置

Orca → 设置 → 插件 → 找到开发插件 **Loadout**。三个设置项按需填写：

| 设置 | 什么时候填 |
|---|---|
| Server environment | 本地保存了多个服务器环境时才需要，填 `orca environment list` 里的名称或 id；本机填 `100.119.10.86`。只有一个服务器时留空即可。 |
| Orca CLI path | 自动找不到本地 `orca.exe` 时，填它的完整路径（通常在 `C:\Users\lenovo\AppData\Local\Programs\orca\resources\bin\orca.exe`）。 |
| Server orca-skill path | 服务器上的 CLI 不在默认位置时填；默认空表示 `~/.orca-skill-library/bin/orca-skill`。 |

改完设置后重开面板或点一次 **刷新**。

---

## 六、排查问题

面板顶部的红色提示标题就是错误码，对照处理：

| 错误码 | 处理 |
|---|---|
| `no_focused_workspace` | Orca 当前没有聚焦的工作区；先打开一个服务器工作区，再刷新。 |
| `server_cli_not_installed` | 服务器上找不到 `orca-skill` 或 `node`；回到第一节重装，并在服务器上确认 `~/.orca-skill-library/bin/orca-skill --help` 能输出帮助。 |
| `environment_ambiguous` | 本地存了多个服务器；在插件设置 Server environment 里填 `100.119.10.86`。 |
| `environment_not_found` | 本地没有可用的服务器环境；在 Orca 里重新配对服务器，或检查设置里填的名称。 |
| `orca_cli_not_found` | 本地找不到 `orca` 命令；在插件设置 Orca CLI path 里填 `orca.exe` 的完整路径。 |
| `unsupported_workspace` | 当前工作区位于远程 Windows 服务器；本插件支持本机工作区（含 Windows）和 Linux/macOS 远程服务器工作区。 |
| `local_cli_not_installed` | 本机未找到 `cli/orca-skill.mjs`；请运行 `scripts/install-local.ps1`，或在插件设置 `Plugin repo path` 中填写本机仓库路径。 |
| `node_not_found` | 本机未找到 Node.js 20+；请安装 Node.js 并重启 Orca。 |
| `timeout` | 命令 45 秒内没跑完；检查服务器是否在线、终端是否有卡住的命令，然后重试。 |
| `output_truncated` | 输出超过终端约 2000 行（通常是 skill 太多）；减少一次要看的数量，或直接在服务器上用 `orca-skill list` 查。 |
| `LINK_CONFLICT`（链接冲突） | 工作区里已经有同名的真实文件夹或别的软链接；手动改名或移走后重试，插件不会覆盖或删除它们。 |
| `orca_cli_failed` | 本地 `orca` 命令本身报错；看提示里附带的输出原文，必要时在 PowerShell 里手动执行一次同样命令。 |
| `request_failed` / `internal_error` | 面板请求异常；重开面板或执行 `orca plugin dev reload ./plugin --json` 后再试。 |

---

## 七、卸载

- **本地插件**：

  ```powershell
  orca plugin dev unload C:\Users\lenovo\orca-skill-sync\plugin
  ```

  不需要时可再删除 `C:\Users\lenovo\orca-skill-sync` 文件夹。

- **服务器 CLI**（只删 CLI，skills 全部保留）：

  ```sh
  cd ~/orca-skill-sync
  bash scripts/install-server.sh --uninstall
  ```

  库里的 skill 如需删除，手动删 `~/.orca-skill-library/skills/<名字>`。

- **某个工作区的开关记录**：先 `disable` 掉已开的 skill，再删除该工作区里的 `.orca-skills.json`。
  例如：

  ```sh
  ~/.orca-skill-library/bin/orca-skill --workspace "/服务器上的/工作区/路径" disable my-skill
  ```
