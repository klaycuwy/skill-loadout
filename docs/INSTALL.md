# 安装与使用（Skill Loadout）

Skill Loadout 分两部分：

- **CLI `orca-skill`**（v1.3.5，Node.js 20+，零依赖）：管理 `~/.orca-skill-library/` 共享 skill 库，并在每个工作区里建/删 skill 链接或镜像（Linux 工作区需要在工作区所在的机器上安装，远程服务器和 Linux 本机都一样，macOS 尚未测试；Windows 本机工作区直接使用插件自带的一份 CLI，无需另装）。
- **本地 Orca 插件**：装在你电脑的 Orca 客户端里，提供右侧边栏面板。远程服务器工作区和 Linux 本机工作区通过本地 `orca` 命令开一个临时终端，执行工作区所在机器上的 `orca-skill`；**Windows 本机工作区**直接在本机运行插件自带的 `orca-skill.mjs` 管理 `%USERPROFILE%\.orca-skill-library`（全部使用镜像模式，即独立副本，无需管理员权限或开发者模式）。

按下面顺序做一遍即可。示例中的 `/服务器上的/工作区/路径`、`user@your-server` 和 `alice` 都是占位符。CLI 示例使用安装脚本的默认完整路径 `~/.orca-skill-library/bin/orca-skill`（脚本不会自动把它加入 `PATH`）；如果想直接输入 `orca-skill`，请自行把 `~/.orca-skill-library/bin` 加入 `PATH`（Windows 本机把 `%USERPROFILE%\.orca-skill-library\bin` 加入 `PATH`），或继续使用下面的完整路径。

---

## 一、Linux（服务器或本机）：安装 `orca-skill`

> 要装在**工作区所在的那台机器**上。工作区在远程服务器上，就登录服务器执行下面的步骤；工作区就在这台 Linux 电脑上，就在本机终端执行同样的步骤（插件不会自动安装它，缺少时面板提示 `server_cli_not_installed`）。Windows 本机工作区跳过这一节。

1. 登录服务器（Linux 本机则直接打开终端），拿到仓库（第一次 clone，之后只 pull）：

   ```sh
   git clone https://github.com/klaycuwy/skill-loadout.git ~/skill-loadout
   ```

   已经有这个目录时，只执行：

   ```sh
   cd ~/skill-loadout && git pull
   ```

2. 运行安装脚本：

   ```sh
   cd ~/skill-loadout
   bash scripts/install-server.sh
   ```

   看到类似输出就成功了：

   ```
   Library:   /home/你的用户名/.orca-skill-library
   Installed: /home/你的用户名/.orca-skill-library/bin/orca-skill
   Smoke check: ok (1.3.5)
   ```

   脚本会创建 `~/.orca-skill-library/bin` 和 `~/.orca-skill-library/skills`，把 CLI 复制到 `~/.orca-skill-library/bin/orca-skill`（权限 0755），并检查 Node.js 版本（需要 Node.js 20+）。重复运行是安全的。脚本不会修改 `PATH`；下面所有 CLI 示例都使用完整路径。

   开发调试时可以改用软链接（仓库里的改动立即生效）：

   ```sh
   bash scripts/install-server.sh --link
   ```

> 如果服务器上的库不在默认位置，先设置 `ORCA_SKILL_LIBRARY` 再运行脚本，例如
> `ORCA_SKILL_LIBRARY=~/my-library bash scripts/install-server.sh`。

---

## 二、把 skill 放进库

库目录是 `~/.orca-skill-library/skills/<名字>/`，每个 skill 一个文件夹，文件夹里必须有 `SKILL.md`。

skill 名字必须匹配 `^[A-Za-z0-9][A-Za-z0-9._-]*$`、不超过 255 个字符、不含 `/`、`\`、`..`，并且不能是 `Object.prototype` 成员（如 `toString`、`constructor`）、Windows 设备名（`CON`、`NUL`、`COM1` 等，含 `CON.txt` 这种形式）或以 `.` 结尾；不合规时返回 `INVALID_NAME`。如果库里已经存在这类目录，`list` 会跳过它。

方式 A，直接复制文件夹：

```sh
mkdir -p ~/.orca-skill-library/skills
cp -r /path/to/my-skill ~/.orca-skill-library/skills/
```

方式 B，用 CLI 导入（会做安全检查，同名时加 `--replace` 覆盖旧版本，旧版本会移入回收站）：

```sh
~/.orca-skill-library/bin/orca-skill import /path/to/my-skill
~/.orca-skill-library/bin/orca-skill import /path/to/my-skill --replace
```

`import --replace` 覆盖后会重新同步所有已启用该 skill 的工作区镜像（全局 skill 也会同步全局目录）。

检查库里有哪些 skill、当前工作区开了哪些：

```sh
~/.orca-skill-library/bin/orca-skill --workspace "/服务器上的/工作区/路径" list
```

**关于全局目录与按智能体启用**：`~/.claude/skills`、`~/.agents/skills`、`~/.codebuddy/skills` 里的 skill 对所有项目都生效。通过 `~/.orca-skill-library/bin/orca-skill global set "<分类名>" on` 可以把库里某个分类（标签）设为全局分类，自动将属于该分类的 skill 同步到三个全局目录（并从已登记工作区移除重复的项目级链接，绝不修改或删除 Orca 内置的 `orca-cli` 等非本工具托管目录）；只有某个 skill 的三个全局目录都已成功链接后，才会清理工作区里的同名启用记录，如果某个工作区就是 home 目录则跳过清理。其它未设为全局的 skill 仍按工作区独立开关，也可使用 `~/.orca-skill-library/bin/orca-skill enable <name> --agents claude,antigravity` 仅为选中的智能体启用（仅启用 Antigravity 时写入 `.agent/skills`）。用 `~/.orca-skill-library/bin/orca-skill global sync` 可以手动重新对账全局目录与工作区清理。

**全局分类里单独关掉一个 skill**（1.3.4 起）：面板里点卡片上的电源按钮，或运行 `~/.orca-skill-library/bin/orca-skill global skill <名字> off`。只移除这个 skill 在各全局目录里由本工具管理的链接和副本（含单独导入的全局链接），分类和其他 skill 不变；之后可以像普通 skill 一样只给某个 Bot 或项目打开。`... global skill <名字> on`（面板里「恢复全局」）复原，并清掉各工作区里的重复启用。关闭期间，全局目录里的同名本地 skill 不能导入（先恢复全局），工作区里的照常可以导入。全局副本被你改过时先问怎么处理（命令行加 `--modified trash|keep`）。这个设置跟着 skill 走：分类取消全局再设回、改名、移动分类、重装覆盖、删除后还原都保留。

---

## 三、本地插件

### 方式 A：从 Orca 插件市场安装（推荐）

1. Orca 里打开 **设置 → 插件**，搜索 **Skill Loadout** 并安装；或在终端执行：

   ```powershell
   orca plugin install klaycuwy.skill-loadout
   ```

   第一次安装会返回 `approval_required`，列出插件要的权限（在本机运行自己的代码、读取工作区、自己的存储与设置），并打印一条带 `--approve <指纹>` 的命令。确认无误后执行那条命令。在设置页安装时，按界面提示确认即可。

2. 打开面板：Orca 右侧边栏的面板列表里选 **Skill Loadout**。

3. 更新：由 Orca 自动完成（默认开启"自动更新插件"），面板底部只显示当前版本号，不再显示"检查更新"按钮。Orca 只更新插件本身；远程服务器和 Linux 本机上的 `orca-skill` 要在那台机器上自己更新：`cd ~/skill-loadout && git pull && bash scripts/install-server.sh`。面板发现那台机器上的工具比插件旧（或旧到不报版本号）时，会在顶部提示这条命令，可以直接复制。

插件已经自带 CLI，**Windows 本机工作区装好即可用**；**远程服务器工作区和 Linux 本机工作区**还需要先按第一节在对应机器上安装 `orca-skill`。

### 方式 B：从仓库以开发插件方式加载（参与开发时用）

1. 打开 PowerShell，克隆仓库（第一次），默认放在 `C:\Users\alice\skill-loadout`：

   ```powershell
   git clone https://github.com/klaycuwy/skill-loadout.git C:\Users\alice\skill-loadout
   ```

2. 加载 `plugin` 文件夹：

   ```powershell
   cd C:\Users\alice\skill-loadout
   orca plugin dev load ./plugin --json
   ```

   第一次加载同样会返回 `approval_required`，确认后执行它打印的 `--approve <指纹>` 命令：

   ```powershell
   orca plugin dev load ./plugin --approve <指纹>
   ```

3. 以后更新：面板底部的更新按钮会 `git pull` 并重新加载；也可以手动：

   ```powershell
   cd C:\Users\alice\skill-loadout
   git pull
   orca plugin dev reload ./plugin --json
   ```

   如果改了插件清单或权限，需要按提示重新 `--approve` 一次。

> **从 v1.0.0 及更早版本升级**：v1.1.0 把插件 ID 从 `skill-sync` 改成了 `skill-loadout`，Orca 会把它当成一个新插件。
> 更新代码后请先 `orca plugin dev unload ./plugin`，再按上面第 2 步重新 `dev load` 并 `--approve`；之前在插件设置里填过的值（如 Server environment、Plugin repo path）需要重新填一次。
> 改用方式 A 时，先 `dev unload` 旧的开发插件，避免出现两个 Skill Loadout 面板。

---

## 三之二、Windows 本机工作区使用与同步服务器 Skill 库

Skill Loadout 已支持 **Windows 本机工作区**（左侧带 `Local Windows` 标记的项目）：

- **开箱即用**：插件优先使用自己自带的 `cli\orca-skill.mjs`（其次是 `%USERPROFILE%\.orca-skill-library\bin\orca-skill.mjs`、本机仓库里的 `cli\orca-skill.mjs`），在 Windows 本机使用独立的技能库 `%USERPROFILE%\.orca-skill-library\skills\`，所有目标目录均采用镜像模式（独立副本），无需管理员权限。需要本机安装 Node.js 20+。插件不会从当前工作目录向上查找插件仓库（避免被工作区里的伪造仓库欺骗）；插件自带的 CLI 缺失时（插件文件损坏），重新安装插件，或在插件设置 **Plugin repo path** 填写本机仓库目录。
- **可选：安装本机 `orca-skill` 命令**（方便在 PowerShell 直接手动调用）：

  ```powershell
  cd C:\Users\alice\skill-loadout
  powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1
  ```

  脚本会写到 `%USERPROFILE%\.orca-skill-library\bin\orca-skill.mjs` 和 `orca-skill.cmd`，同样不会自动加入 `PATH`；可直接用完整路径调用，或自行把 `%USERPROFILE%\.orca-skill-library\bin` 加入 `PATH`。

- **可选：本机 Windows 端到端自检脚本**：在仓库根目录执行 `node plugin/scripts/e2e-windows.mjs`（需 Node.js 22.18+），按插件真实本地路径跑完所有核心场景并打印中文汇总表；全程仅在系统临时目录中运行，绝不触碰你真实的 skill 库和智能体配置。

- **同步 skill 库和分类（服务器 ↔ 本机 Windows，使用本机 SSH）**：

  同步是**“源端覆盖目标端”的单向操作**：`sync-from-server` 把服务器当源端、本机 Windows 当目标端；`sync-to-server` 反过来把本机 Windows 当源端、服务器当目标端。两个方向都：

  - 目标端与源端同名的 skill 会被源端版本覆盖；被覆盖的旧版本会移入**目标端**回收站（`.trash/`），并在输出里打印具体路径（`旧版本已移入回收站：<路径>`）。
  - 目标端独有的 skill 默认保留，只有加 `-Prune` 才会通过 CLI 的 `remove` 清理工作区/全局链接后移入目标端回收站。
  - 不会覆盖目标端的 `workspaces.json`、`bin/` 和已有 `.trash/`；比较时忽略 `__pycache__`、`*.pyc`、`.orca-skill-managed.json` 和纯 CRLF/LF 差异。

  **从服务器拉取到本机 Windows（Server → Local，源端=服务器，目标端=本机）：**

  ```powershell
  cd C:\Users\alice\skill-loadout
  powershell -ExecutionPolicy Bypass -File scripts\sync-from-server.ps1 -Server user@your-server
  ```

  **从本机 Windows 反向推送到服务器（Local → Server，源端=本机，目标端=服务器）：**

  ```powershell
  cd C:\Users\alice\skill-loadout
  powershell -ExecutionPolicy Bypass -File scripts\sync-to-server.ps1 -Server user@your-server
  ```

  常用可选参数（双向通用，也可以用对应的 `.mjs` 脚本加 `--flag`）：

  - `-DryRun`：仅预览会新增/更新/清理哪些 skill，不改动目标端文件。
  - `-AddOnly`（`sync-from-server.ps1` 也支持 `-AddOnly`，`.mjs` 对应 `--add-only`）：只补充目标端缺失的 skill，不覆盖目标端已有的同名 skill（对应 meta 信息也不覆盖）。
  - `-SyncGlobal`：连同全局分类设置（包括哪些 skill 单独关掉了；不加时目标端保持自己的设置）一起同步到目标端 `meta.json`，并在目标端运行 `global sync`（拉取时在本机运行，推送时在服务器运行）。不加时，如果目标端已有全局分类且本次有新增/清理/标签变化，也会自动尝试运行 `global sync`。
  - `-Prune`：将目标端存在但源端已移除的 skill 通过 CLI 的 `remove` 清理已登记工作区和全局目录链接后移入目标端回收站；如果找不到 `orca-skill` CLI，会退化为只移动库目录并打印警告（不清理工作区/全局链接）。
  - `-Identity` / `--identity`：SSH 私钥路径，支持 `~/` 和 `~\` 开头。
  - `-Server` / `--server`（也可用环境变量 `ORCA_SKILL_SYNC_SERVER` 指定默认值）：服务器地址不能以 `-` 开头，也不能包含空白或控制字符。
  - 同步中按 `Ctrl+C` 中断会清理本地临时目录（`.sync-tmp-*`、`orca-skill-push-*`、`skills/.sync-*`）；如果推送时已上传临时归档但未完成合并，或远端临时归档清理失败，会打印需要手动删除的远端路径（例如 `user@your-server:~/.orca-skill-push-....tar.gz`）。

  同步完成后，在 Orca 右侧 **Skill Loadout** 面板点一次 **刷新** 即可看到最新列表。

- **Skill 回收站（本机 Windows 与服务器两端通用）**：
  - 在 Skill Loadout 面板删除（或覆盖安装替换）任意 skill 时，文件不会立即永久销毁，而是连同原分类/元数据移入 `~/.orca-skill-library/.trash/`（元数据侧车在 `.trash/.meta/<id>.json`）。
  - 点击面板右上角 **⋯** 菜单里的 **回收站**（有已删除项时 ⋯ 按钮上会显示数量角标）即可展开回收站抽屉，支持 **一键还原**（同名冲突时可确认覆盖还原）、**永久删除单个** 或 **清空回收站**。
  - 也可在终端通过 CLI 操作：服务器终端用 `~/.orca-skill-library/bin/orca-skill` 运行 `trash list`、`trash restore [--replace] <id>`、`trash delete <id>`、`trash empty`；Windows 本机已安装 CLI 时用 `%USERPROFILE%\.orca-skill-library\bin\orca-skill.cmd trash ...`。
  - 删除（`remove`）会先对所有已登记工作区和全局目录做只读预检，任一处被阻挡（如镜像被手动修改）就返回 `REMOVE_BLOCKED` 且全部不做修改；被改过的副本会列出来，在面板里选择处理方式，或在命令里加 `--modified trash|keep` 后即可删除；`meta.json` 不可读或格式错误时 `remove` 和 `trash restore` 也会在动任何东西之前失败。
  - 镜像校验会忽略 `__pycache__/`、`*.pyc`、`*.pyo`、`.DS_Store`、`Thumbs.db`、`desktop.ini`，这些不会被复制进镜像，也不算“用户修改”。
  - `.git`（目录或文件）不会随 skill 装进库和镜像，也不计入文件数和体积。

---

## 四、使用

1. 在 Orca 里打开项目或 Bot（下文统称工作区）。**当前聚焦的工作区就是开关与库级操作的作用范围**（本机工作区显示「本机」，远程工作区显示「服务器 my-server」）：在 Bot 里开关的是这个 Bot 的 skill，切到项目开关的是这个项目的。新建的 worktree 是单独的工作区，要另外开启。
2. 打开右侧的 **Skill Loadout** 面板，确认顶部显示的是这个工作区。面板打开时会自动读取列表，之后可以点 **刷新**。
3. 面板以「**全局 · 所有 Bot 和项目**」「**当前 Bot / 项目 · 已启用**」「**当前 Bot / 项目 · 未启用**」分区展示 skill（「全部」里不重复列出全局分类中的 skill（点进该分类或搜索即可看到），单独设为全局的、需要处理的仍会显示），顶部有查找框（按名称、显示名、说明过滤库里的 skill）和分类筛选区（「全部」和带颜色的分类标签，再点一次已选中的分类会取消勾选、回到「全部」）：
   - 每张 skill 卡片右侧有 Agent logo 按钮（Claude、Antigravity、CodeBuddy、Codex）和一个「全部」按钮：点某个 logo 单独开/关该 Agent，点「全部」一次开/关所有 Agent。Codex 与 Antigravity 共用 `.agents/skills`，开启 Codex 会自动带上 Antigravity，取消 Antigravity 也会同时取消 Codex。已启用的 skill 会排在「已启用」分区。
   - 顶部分类区可点分类筛选；分类标签上的地球图标可设为/取消全局分类（会弹确认）；全局分类的 skill 卡片上有电源按钮，只关掉这一个，关掉后卡片上可「恢复全局」；右键分类可重命名，拖动分类可排序。
   - 卡片上的分类标签可点开分类选择器，把 skill 移动到/添加到其它分类或新建分类；铅笔按钮修改分类与一句话介绍；垃圾桶按钮删除该 skill（移入回收站）。
   - 右上角 ＋ 搜索 skills.sh 或从 GitHub 安装 skill，⟳ 刷新；**⋯** 菜单里有 **回收站**、**体检**（检查失效链接、同名冲突等问题，能自动修的会出现 **修复** 按钮）和 **显示所有智能体**。
   - 副本被你改过的 skill，关闭或删除时会让你选怎么处理：移到回收站（关闭时是「**移到回收站并停用**」），或原地保留、插件不再管理（「**原地保留（插件不再管理）**」；全局目录里的副本是「**保留在全局目录（插件不再管理）**」）。没选之前什么都不会改。
   - 只有发现缺失链接、同名冲突、失效链接、残留链接等异常时，卡片上才显示问题摘要；正常状态不再显示「已同步到 3 个目录」之类的文字。
   - 库级操作（分类、删除、安装、体检、回收站等）会带上当前列表的 `workspaceId`；若执行前焦点已切到其它工作区，操作会被拒绝并提示 `WORKSPACE_CHANGED`，刷新后再操作即可。
   不方便用面板时，也可以在服务器终端用下面的命令开关（效果完全相同）：

   ```sh
   ~/.orca-skill-library/bin/orca-skill --workspace "/服务器上的/工作区/路径" enable my-skill
   ~/.orca-skill-library/bin/orca-skill --workspace "/服务器上的/工作区/路径" disable my-skill
   ```

   链接方式：工作区的 `.claude/skills/`（Claude Code）和 `.codebuddy/skills/`（CodeBuddy）使用指向库的**软链接**；`.agents/skills/`（Codex、Antigravity；Windows 本机工作区所有目录都用镜像）和 `.agent/skills/`（仅 Antigravity）使用**镜像**（真实目录里的独立副本 + `.orca-skill-managed.json` 标记），因为 Antigravity 不跟随软链接。如果两个目标目录其实是同一个物理目录（例如 `.agents/skills` 是指向 `.claude/skills` 的软链接，或者 Orca Bot 里 `.claude/skills` 和 `.agents/skills` 都是指向同一个 `skills` 目录的软链接），只通过主目录（真实目录；都是软链接时取排在前面的）管理，另一个目录在结果中标记为 `shared`；并且只要这个物理目录里有任何一个目标是镜像目录（`.agents/skills`、`.agent/skills`），其中的 skill 一律用镜像副本而不是软链接（工作区和用户级全局目录都一样），否则 Antigravity 识别不到。v1.3.0 在这类目录里留下的、已记录在 `.orca-skills.json`（或全局分类）中的软链接，`list`/`doctor` 会提示为需要修复（`legacy symlink, needs mirror`），面板打开时会自动换成副本（再次开启、`resync`、`doctor --fix` 也可以）；不在记录里的条目（你手工建的软链接、目录里自带的 skill 文件夹）一律不动，只有你对同名 skill 主动执行开启时才会接管。
   **改 skill 文件会影响谁**：

   | 在哪里改 | 影响 |
   |---|---|
   | 库 `~/.orca-skill-library/skills/` | 所有启用它的工作区（镜像在面板刷新时同步） |
   | 软链接目录：Linux 上的 `.claude/skills`、`.codebuddy/skills`（含全局目录） | **等于直接改库**，所有启用它的工作区都会变；智能体自己改 skill 文件时也一样 |
   | 镜像目录：`.agents/skills`、`.agent/skills`，以及 Windows 上的全部目录 | 只影响这一份；它从此不再随库更新，面板会提示“副本被你改过” |

   v1.2.1 及更早版本的镜像是硬链接，和库是同一个文件，原地编辑会串改库和其他工作区；升级后第一次刷新会自动换成独立副本。
4. **新对话一定生效，已打开的通常要重开**（CodeBuddy 例外：新开启的 skill 需在当前对话里点名使用，或开新对话）。
5. 每个工作区单独记录在它自己的 `.orca-skills.json` 里，一个工作区的开关不会改变其他工作区或你本地电脑的开关。文件内容则不是完全隔离的，见上面第 3 条的表格。

---

## 五、插件设置

Orca → 设置 → 插件 → 找到开发插件 **Skill Loadout**。四个设置项按需填写：

| 设置 | 什么时候填 |
|---|---|
| Server environment | 本地保存了多个服务器环境时才需要，填 `orca environment list` 里的名称或 id；本机填 `my-server`。只有一个服务器时留空即可。 |
| Orca CLI path | 自动找不到本地 `orca.exe` 时，填它的完整路径（通常在 `C:\Users\alice\AppData\Local\Programs\orca\resources\bin\orca.exe`）。留空时还会尝试环境变量 `ORCA_CLI_COMMAND`，再查 `PATH` 和默认安装位置。 |
| Server orca-skill path | 服务器上的 CLI 不在默认位置时填；默认是 `~/.orca-skill-library/bin/orca-skill`（清空也回退此路径）。支持 `~/` 或 `$HOME/` 开头，由服务器 shell 展开。 |
| Plugin repo path | 只对开发插件（方式 B）有用：自更新或备用 CLI 查找找不到本机 `skill-loadout` 仓库时填仓库目录（例如 `C:\Users\alice\skill-loadout`）。留空时按插件目录、`%USERPROFILE%\skill-loadout`、`~/skill-loadout`（并兼容旧名 `orca-skill-sync`）自动查找。 |

改完设置后重开面板或点一次 **刷新**。

---

## 六、排查问题

面板语言跟随 Orca（Orca 为中文时显示中文，否则显示英文）。下表按中文标题列出，部分标题会在后面附带 `(错误码)`；未单独列出的错误会显示「操作失败 (错误码)」。按标题或错误码对照处理：

| 错误码 / 面板标题 | 处理 |
|---|---|
| `no_focused_workspace` / 未选中 Workspace | Orca 当前没有聚焦的工作区；先打开一个工作区，再刷新。 |
| `workspace_path_unknown` / 找不到 Workspace 的文件夹 | 服务器没有返回该工作区的文件夹路径；稍等几秒刷新，或确认工作区仍在服务器上存在。 |
| `server_cli_not_installed` / 服务器（或本机）未安装同步工具 | 工作区所在的机器（服务器或 Linux 本机）上找不到 `orca-skill` 或 `node`；回到第一节安装，并在那台机器上确认 `~/.orca-skill-library/bin/orca-skill --help` 能输出帮助。 |
| `local_cli_not_installed` / 本机未找到 orca-skill 脚本 | 插件自带的 `cli/orca-skill.mjs` 不见了（插件文件损坏）；在 Orca 里重新安装插件，或在插件设置 `Plugin repo path` 中填写本机仓库路径。 |
| `node_not_found` / 本机未找到 Node.js | 本机未找到 Node.js 20+；请安装 Node.js 并重启 Orca。 |
| `local_command_failed` / 本机同步工具执行失败 | 本机 `orca-skill` 子进程失败或输出不是有效 JSON；展开详细信息查看日志。 |
| `environment_ambiguous` / 检测到多个服务器环境 | 本地存了多个服务器；在插件设置 Server environment 里填 `my-server`。 |
| `environment_not_found` / 未找到服务器环境 | 本地没有可用的服务器环境；在 Orca 里重新配对服务器，或检查设置里填的名称。 |
| `orca_cli_not_found` / 未找到本地 Orca CLI | 本地找不到 `orca` 命令；在插件设置 Orca CLI path 里填 `orca.exe` 的完整路径，或设置环境变量 `ORCA_CLI_COMMAND`。 |
| `unsupported_workspace` / 不支持的 Workspace | 当前工作区位于远程 Windows 服务器；本插件支持本机工作区（含 Windows）和 Linux 远程服务器工作区。 |
| `timeout` / 操作超时 | 默认命令超时为 45 秒；`install` / `install --from` 下载仓库超时为 150 秒；远端 `orca terminal create` 超时为 30 秒并会报 `orca_cli_timeout`。检查网络/服务器是否在线后重试。 |
| `remote_runtime_unavailable` / 暂时连不上服务器 | 本机 `orca` 命令连不上服务器，已自动重试 3 次；通常是网络/中转太慢，稍后刷新重试。 |
| `output_truncated` / 输出被截断 | 远端终端只保留约 2000 行（256 KB，通常是 skill 太多）；减少一次要看的数量，或直接在服务器上用 `~/.orca-skill-library/bin/orca-skill list` 查。 |
| `WORKSPACE_CHANGED` / Workspace 已切换 | 面板列表加载后焦点切到了另一个工作区；本次操作已取消且未改动任何内容，刷新后再点一次。 |
| `LINK_CONFLICT`（默认标题「操作失败」或冲突提示） | 工作区或全局目录里已有同名真实文件夹或别的软链接；手动改名或移走后重试，插件不会覆盖或删除它们。 |
| `FILE_IN_USE` / 有文件正被其他程序占用 | 某个 skill 文件夹里的文件正被别的程序打开（Windows 上会锁住），该文件夹保持原样。提示里会写明是哪个文件；关掉那个编辑器、终端或智能体后，再做一次同样的操作即可。 |
| 「里的文件和库里完全一样，可能是旧版没删完的残留」 | v1.2.1 及更早版本在文件被占用时会停用到一半，留下没有管理标记的文件夹。它和你自己特意保留的副本无法区分，所以不会自动删除；不需要的话，手动删掉提示里的文件夹，再重新启用或停用一次。 |
| `REMOVE_BLOCKED` / 无法删除 Skill | 预检发现工作区或全局目录被阻挡（如镜像被手动修改、记录文件损坏）；技能库和所有位置都未改动，先处理提示里的冲突路径。如果只是副本被改过，面板会直接让你选择处理方式（命令行加 `--modified trash` 或 `--modified keep`）。 |
| `MIRROR_MODIFIED` / 副本被你改过，没有动它 | 要关闭的目录里有你改过的副本。在卡片上选「移到回收站并停用」或「原地保留（插件不再管理）」；命令行用 `disable <名字> --modified trash`（或 `keep`），全局目录里的副本用 `global resolve <名字> --modified trash`（或 `keep`）。 |
| `LOCK_TIMEOUT` / 技能库正被另一个操作占用 | 另一个窗口、命令或同步脚本正在修改同一个库，等了 10 秒仍未结束，本次什么都没改；稍后重试。异常退出留下的锁会自动清除，不需要手动删文件。 |
| `TRASH_NO_SKILL_MD` / 不能还原到技能库 | 这份改过的副本里没有 `SKILL.md`。文件仍在 `~/.orca-skill-library/.trash/<id>/`，请手动取回。 |
| `TRASH_NOT_FOUND` / 回收站中已找不到该记录 | 该条目可能已被还原或永久删除；刷新回收站列表。 |
| `SKILL_EXISTS` / 库中已存在同名 Skill | 还原时目标名称已在库中存在；选择「覆盖还原」或先处理库中的同名 Skill。 |
| `SKILL_IS_GLOBAL` / 该 Skill 属于全局分类 | 全局分类里的 Skill 自动安装到所有项目和所有 Agent，不能在单个工作区里单独开关。想单独控制某一个，先把它从全局里单独关掉（卡片上的电源按钮，或 `global skill <名字> off`）。 |
| `invalid_name` / `INVALID_NAME` / Skill 名称无效 | 名称不符合规则，或是保留名（`toString`、`CON`、`NUL.txt`、以 `.` 结尾等）。 |
| `invalid_agent` / Agent 参数无效、`invalid_tag` / `INVALID_TAG` / 分类格式无效 | 检查传入的 Agent id 或分类格式（分类 1–32 字符，不能含逗号或换行，最多 20 个）。 |
| `invalid_input` / `invalid_path` / 操作失败 | 请求参数或路径无效（例如下载 token 格式不对、路径含控制字符）；重新选择/填写后重试。 |
| `orca_cli_failed` / `orca_cli_timeout` / `orca_cli_not_found` 等 `orca_cli_*` | 本地 `orca` 命令本身报错或超时；看提示里附带的输出原文，必要时在 PowerShell 里手动执行一次同样命令。 |
| `bad_frame` / `terminal_exited` / `remote_command_failed` / `command_too_long` / 操作失败 | 远端回包无法解析、终端提前退出、命令无回包或一次传入的 skill 名称过多；重试或减少一次操作的数量。 |
| `UNKNOWN_COMMAND`、`UNKNOWN_FLAG` / 服务器上（或本机）的同步工具版本太旧 | 工作区所在机器上的 `orca-skill` 不支持该操作；按第一节在那台机器上更新 CLI。 |
| `INVALID_URL` / 链接无法识别 | 粘贴公开 GitHub 仓库链接或其中文件夹链接（`…/tree/<ref>/<path>`）；解码后路径段含 `/`、`\` 或 `..` 的链接会被拒绝。 |
| `REPO_NOT_FOUND` / 找不到这个仓库、`REF_NOT_FOUND` / 找不到这个分支或版本、`PATH_NOT_FOUND` / 找不到这个文件夹 | 仓库不存在/私有、分支或提交不存在、链接路径不存在或解析到下载内容之外。检查链接后重试（提交号需完整 40 位；名字带 `/` 的分支如 `tree/feature/x` 可以直接粘贴）。 |
| `DOWNLOAD_FAILED` / 下载失败、`DOWNLOAD_EXPIRED` / 下载已过期、`GIT_NOT_FOUND`（服务器端安装）/ 未安装 git | 服务器无法访问 GitHub / git 失败；下载结果只保留一小时，重新检测链接；服务器需安装 git。 |
| `plugin_repo_not_found` / 未找到插件仓库目录 | 在插件设置 `Plugin repo path` 指向本机 `skill-loadout` 仓库目录（插件不会从当前工作目录向上查找）。 |
| `plugin_repo_mismatch` / 插件仓库地址不匹配 | 该仓库的 `origin` 远程不是 `skill-loadout`（或旧名 `orca-skill-sync`）；修正 `origin` 或设置正确的 `Plugin repo path`。 |
| `plugin_repo_upstream_mismatch` / 操作失败 (`plugin_repo_upstream_mismatch`) | 当前分支处于 detached HEAD，或跟踪的远程不是 `origin`；切回跟踪 `origin` 的分支（如 `git branch --set-upstream-to=origin/main`）后重试。自更新只从 `origin` 拉取。 |
| `plugin_repo_dirty` / 本地插件仓库有未提交的改动 | 为避免覆盖本地修改已取消更新；先清理或提交仓库改动。 |
| `plugin_repo_diverged` / 本地插件仓库与远程分叉 | 本地分支有未推送提交，无法快进更新；手动处理后再试。 |
| `git_not_found` / 未找到本地 Git、`git_failed` / Git 操作失败 | 本机未安装 Git 或 `git fetch/pull` 出错；安装 Git 或检查网络/权限。 |
| `orca_skill_failed` / `request_failed` / `internal_error` / 操作失败 | 面板请求异常或 CLI 返回未归类错误；重开面板或执行 `orca plugin dev reload ./plugin --json` 后再试。 |

---

## 七、卸载

- **本地插件**：从插件市场安装的，在 Orca **设置 → 插件** 里卸载，或执行 `orca plugin uninstall klaycuwy.skill-loadout`；以开发插件方式加载的：

  ```powershell
  orca plugin dev unload C:\Users\alice\skill-loadout\plugin
  ```

  不需要时可再删除 `C:\Users\alice\skill-loadout` 文件夹。

- **Windows 本机 CLI**（如果执行过可选的 `scripts\install-local.ps1`）：

  ```powershell
  cd C:\Users\alice\skill-loadout
  powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1 -Uninstall
  ```

  它只删除 `%USERPROFILE%\.orca-skill-library\bin\orca-skill.mjs` 和 `orca-skill.cmd`，`skills\` 全部保留；如安装到了自定义库，加 `-Library` 或先设置 `ORCA_SKILL_LIBRARY`。也可以手动删除这两个文件。

- **服务器 CLI**（只删 CLI，skills 全部保留）：

  ```sh
  cd ~/skill-loadout
  bash scripts/install-server.sh --uninstall
  ```

  库里的 skill 如需删除，手动删 `~/.orca-skill-library/skills/<名字>`。

- **某个工作区的开关记录**：先 `disable` 掉已开的 skill，再删除该工作区里的 `.orca-skills.json`。
  例如：

  ```sh
  ~/.orca-skill-library/bin/orca-skill --workspace "/服务器上的/工作区/路径" disable my-skill
  ```
