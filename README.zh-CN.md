<div align="center">

<img src="plugin/assets/store/icon.png" width="96" alt="Skill Loadout 图标">

# Skill Loadout（技能装配）

**一套 skill 库，Claude Code、Codex、Antigravity、CodeBuddy 同时生效；在 Orca 里按 Bot、按项目分别开关。**

[English](README.md) · 简体中文

![version](https://img.shields.io/badge/version-1.3.4-a78bfa)
![license](https://img.shields.io/badge/license-MIT-blue)
![orca](https://img.shields.io/badge/Orca-%E2%89%A5%201.4.274-6d28d9)
![node](https://img.shields.io/badge/Node.js-20%2B-339933)
![platforms](https://img.shields.io/badge/workspaces-Linux%20%7C%20Windows-555)

<img src="docs/images/zh-CN/cover.png" alt="Skill Loadout 面板：一套 skill 库，四个智能体同时生效" width="860">

</div>

## 演示视频

<!-- GitHub 只有在上传的附件地址单独占一行时才显示播放器；同一个文件在 docs/media 里也有一份。 -->

https://github.com/user-attachments/assets/5437fe54-82eb-4c35-bd07-17aacecde0b3

30 秒看完：一套 skill 库供四个智能体使用、按工作区开关、查找和安装 skill、整类设为全局，以及改过的副本怎么处理。
[English video](README.md#demo) · 没看到播放器？[打开视频文件](docs/media/promo.zh-CN.mp4)

## 为什么做这个

每个编程智能体都在自己的目录里找 skill：Claude Code 看 `.claude/skills`，Codex 看 `.agents/skills`，
Antigravity 看 `.agent/skills`，CodeBuddy 看 `.codebuddy/skills`。手动维护四份副本很麻烦；全塞进全局目录，
又会让每个项目都加载所有 skill。

Skill Loadout 只维护**一份共享 skill 库**，在 Orca 侧边栏面板里**按工作区挑选每个智能体能用哪些 skill**。
在一个工作区里打开或关闭某个 skill，不会改变其他工作区的开关，也不会改动你电脑上的全局配置。
（开关是分开的，文件内容不一定：见[改 skill 文件会影响谁](#改-skill-文件会影响谁)。）

## 支持 Bot 对话与项目对话

在 Orca 里和 Bot 对话、在项目里对话，都能用。

- **每个 Bot、每个项目各有一套开关**，互不影响。（开关是分开的，文件内容不一定：见[改 skill 文件会影响谁](#改-skill-文件会影响谁)。）
- **面板跟着你走**：在 Bot 里打开面板，开关的就是这个 Bot 的 skill；切到项目，开关的就是这个项目的。
- **Bot 派出去干活的智能体，用的是它干活所在工作区的 skill**，不是 Bot 自己那套。新建的 worktree 是一个单独的工作区，
  需要在那里另外打开（全局分类到处生效）。
- **开关之后，新开的对话一定生效，已打开的通常要重开。**
- **在 Bot 里，Claude Code、Codex、Antigravity 共用同一个 skill 文件夹**：某个 skill 只要开给其中一个，三个都能看到，
  所以点任意一个，三个一起开关；CodeBuddy 是单独开关的。
- **Bot 自己写的 skill 不会弹导入提示**：放在 Bot 自己 `skills/` 目录里的 skill，Bot 改多少次都不弹横幅。仍可从
  **＋ → 导入本地 skill** 手动导入；导入后由插件管理，Bot 再改它会变成“改过的副本”。

<img src="docs/images/zh-CN/screenshot-bot.png" alt="在 Bot 里和在项目里打开面板，各自开着不同的 skill" width="860">

## 功能一览

- **导入本地 skill**。点「查看」检查智能体目录里发现的 skill，自选要导入的项和保留的版本。原件进回收站，原位置改用链接或镜像，智能体照常可用。Orca 自带的 skill 只列出不导入，由 Orca 自己更新。
- 从 **＋ → 导入本地 skill** 可取消忽略。内容变化后会重新提示。点地球图标旁的断链按钮，可关闭单个 skill 导入时保留的全局访问。

<table>
<tr>
<td width="50%" valign="top">

### 按工作区开关 skill

- 点一下叠层按钮，为这台机器上装了的所有智能体启用 skill
- 没装的智能体会自动隐藏，在 **⋯** 菜单里可全部显示
- 分类上方的查找框按名称和说明过滤库里的 skill
- 也可以只点某个智能体的图标，单独给它启用
- 只影响当前聚焦的工作区
- 支持远程 Linux 服务器和 Windows 本机工作区
- 深色、浅色主题都适配；界面中英文跟随 Orca 的语言

</td>
<td width="50%"><img src="docs/images/zh-CN/screenshot-toggle.png" alt="按工作区开关 skill"></td>
</tr>
<tr>
<td width="50%" valign="top">

### 搜索 skills.sh 或贴 GitHub 链接安装

- 点面板右上角 **＋**，直接打字即可搜索 **skills.sh** 目录（按安装量排序），也可以粘贴公开 GitHub 仓库或文件夹链接
- 点搜索结果右侧的 **＋** 可扫描其 GitHub 仓库并一键安装单个 skill；贴链接则会列出仓库里所有带 `SKILL.md` 的 skill 勾选安装
- 已在库里的 skill 会标出「库里有」或「同名」，覆盖前的旧版本进回收站
- 超过大小上限的 skill 不会安装

> **第三方服务与隐私说明：** 在 **＋** 输入框里输入非链接关键词时，插件 worker 会将输入的搜索词直接发送到 `https://skills.sh/api/search` 查询结果；直接粘贴 GitHub 链接不会请求 skills.sh。

</td>
<td width="50%"><img src="docs/images/zh-CN/screenshot-install.png" alt="贴 GitHub 链接安装 skill"></td>
</tr>
<tr>
<td width="50%" valign="top">

### 分类管理与全局 skill

- 给 skill 打分类，按分类筛选；右键改名、拖动排序
- 把整个分类设为**全局**：所有项目、所有智能体都能用
- 全局分类里可以**单独关掉一个 skill**（点卡片上的电源按钮）：其他的照常全局，这个仍可只给某个 Bot 或项目打开，点**恢复全局**即可复原
- 同名冲突、失效链接直接在卡片上提示
- **⋯** 菜单里的**体检**检查问题，能自动修的一键修复

</td>
<td width="50%"><img src="docs/images/zh-CN/screenshot-global.png" alt="分类管理与全局 skill"></td>
</tr>
</table>

另外还有：**回收站**（删除或被覆盖的 skill 连同分类一起暂存，可随时还原），以及通过 SSH 在服务器和
Windows 本机之间**双向同步** skill 库。

## 工作原理

> **早期版本**：目前只适配四个智能体（Claude Code、Codex、Antigravity、CodeBuddy），尚未在 macOS 上测试。详见[当前状态与已知限制](#当前状态与已知限制)。

<img src="docs/images/how-it-works.zh-CN.png" alt="Skill Loadout 工作原理" width="100%">

- skill 库在 `~/.orca-skill-library/skills/`（Windows 为 `%USERPROFILE%\.orca-skill-library\skills\`），
  每个 skill 一个文件夹，里面要有 `SKILL.md`。
- 命令行工具 `orca-skill`（Node.js 20+，零依赖）负责在工作区里为各个智能体建立链接，并把开关记录写进该工作区的
  `.orca-skills.json`。
- Orca 插件就是界面：**远程服务器工作区**通过本机 `orca` 命令在服务器上执行 `orca-skill`；**Windows 本机工作区**
  直接运行插件自带的那份 CLI，不开终端标签页。

| 工作区里的目录 | 对应智能体 | 方式 |
|---|---|---|
| `.claude/skills` | Claude Code | 指向库的软链接 |
| `.agents/skills` | Codex、Antigravity | 镜像（独立副本） |
| `.agent/skills` | 仅 Antigravity | 镜像（独立副本） |
| `.codebuddy/skills` | CodeBuddy | 软链接 |

Windows 本机工作区全部使用镜像模式，不需要管理员权限或开发者模式。
有些工作区（例如 Orca 的 Bot）会把 `.claude/skills` 和 `.agents/skills` 都做成指向同一个目录的软链接。Antigravity 不识别
"skill 文件夹本身是软链接"的 skill，所以在这种共用目录里，所有 skill 都用镜像副本而不是软链接，并且只管理这一个目录一次。
1.3.0 在这里开启的 skill 会显示为需要修复；面板下次打开时会自动换成副本（也可以再次开启、`resync` 或 `doctor --fix`）。你手工建的软链接和目录里自带的
skill 文件夹不会被动。库里的 skill 更新后，面板刷新时会自动同步所有工作区和全局目录里的副本；你手动改过的副本不会被覆盖。不是本工具创建的目录，它绝不会覆盖或删除。

### 改 skill 文件会影响谁

工作区之间**并不是完全隔离**的，取决于你改的是哪个目录：

- **软链接目录**（Linux 上的 `.claude/skills`、`.codebuddy/skills`；与镜像目录共用同一个物理目录时除外）：里面就是库本身。在这里改文件等于直接改库，
  **所有启用了它的工作区都会变**。智能体自己改 skill 文件时也一样。
- **镜像目录**（`.agents/skills`、`.agent/skills`，以及 Windows 上的全部目录）：是独立副本。在这里改只影响这一处，
  不会改到库和其他工作区；这份副本从此不再随库更新，面板会提示。

关闭或删除一个副本被改过的 skill 时，工具不会替你决定，而是让你选：**移到回收站并停用**（以后可以还原），或
**保留为项目私有**（文件夹原样留下，不再由插件管理，智能体仍会读到它）。

只想撤掉改动、skill 继续开着时，点卡片上的**恢复成库里的版本**：改过的那份进回收站，换回库里的版本，各智能体的开关不变。

从回收站还原改过的副本，**不会放回原来的位置**，而是用它替换库里的版本，所有用这个 skill 的 Bot 和项目都会跟着变。

v1.2.1 及更早版本的镜像是硬链接，和库其实是同一个文件；下次刷新时会自动换成独立副本。

## 当前状态与已知限制

Skill Loadout 1.3 已经在日常使用，但还是早期版本。安装前请先看一下：

- **只适配了四个智能体**：Claude Code、Codex、Antigravity、CodeBuddy。Orca 能运行的其他智能体（Cursor、Gemini CLI、GitHub Copilot、OpenCode、Grok、Kiro、Qoder 等）**还没有适配**，不会写入它们的 skill 目录。
- **没有在 macOS 上测试过**，无论是作为远程服务器还是本机工作区。
- **1.3 没有人工实测的情况**：远程服务器上的项目（从任何电脑连接）；在 Windows 上用中文输入法打字（输入框的浏览器自动化测试已通过）。
- **已测试的环境**：Linux 本机工作区、Windows 本机工作区。远程 Linux 服务器在之前的版本测过，1.3 没有重新实测。把 Windows 电脑当作*远程服务器*暂不支持。
- **skills.sh 搜索用的是未公开的接口**（`skills` 命令行工具在用的那个）。如果 skills.sh 改了接口，搜索会失效；贴 GitHub 链接安装不受影响。
- **只能从公开的 GitHub 仓库安装**。安装框不支持其他 git 托管平台；本地文件夹可以用「导入」或直接复制进库。
- 仓库根目录本身就是 skill 时，它和下面的子 skill 会分别列出。安装根 skill 会带上整个文件夹（含子 skill 的文件，不含 `.git`）；子 skill 要单独使用，需要另外勾选安装。
- 扫描一个仓库最多列出 200 个 skill。仓库特别大时，请贴那个 skill 所在文件夹的链接。
- **你改过的副本不再随库更新**，直到你决定怎么处理它；面板会标出是哪一个。
- **两种 Bot 目录认不出来**，Bot 自己写的 skill 照常弹导入提示：Windows 上智能体是 Antigravity 的 Bot（`.agents/skills` 里是拷贝，不是链接），以及 `.claude/skills` 原本就是真实文件夹、Orca 改为逐个 skill 链接的 Bot。
- Windows 上，正被其他程序打开的文件无法移动。这时停用 skill 会停下来并告诉你是哪个文件，关掉那个程序再试一次即可。
- **还不能从来源自动更新**：从 GitHub 装的 skill 不会检查新版本，需要重新安装来更新。（你直接改库里的 skill，会同步到所有工作区。）
- 面板不监听磁盘变化：打开面板、切换工作区、每次操作后以及点 ⟳ 时才刷新。
- 开关之后，**新对话一定生效，已打开的通常要重开**。CodeBuddy 例外：新开启的 skill 需在当前对话里点名使用，或开新对话。

欢迎在 [Issues](https://github.com/klaycuwy/skill-loadout/issues) 反馈问题或提出想适配的智能体。

## 快速开始

### 1. 安装插件

Orca 里打开 **设置 → 插件**，搜索 **Skill Loadout** 安装；或在终端执行：

```sh
orca plugin install klaycuwy.skill-loadout
```

按提示确认权限后，在右侧边栏打开 **Skill Loadout** 面板。

### 2a. Windows 本机工作区

不用再装别的：插件自带 CLI，本机有 **Node.js 20+** 即可。

### 2b. Linux 工作区（本机或远程服务器）

插件通过终端调用 `~/.orca-skill-library/bin/orca-skill`，不会自动安装它。所以要在**工作区所在的那台机器**上装一次
CLI（需要 Node.js 20+）：工作区在远程服务器上，就登录服务器执行；工作区就在这台 Linux 电脑上，就在本机执行。

已在 Linux 上测试；macOS 尚未测试。

```sh
git clone https://github.com/klaycuwy/skill-loadout.git ~/skill-loadout
bash ~/skill-loadout/scripts/install-server.sh
```

Orca 只会更新插件，不会更新这个 CLI。插件更新后，请在同一台机器上执行：

```sh
cd ~/skill-loadout && git pull && bash scripts/install-server.sh
```

### 3. 添加 skill

用面板右上角 **＋** 搜索 skills.sh 或从 GitHub 安装，或者直接把 skill 文件夹复制进库：

```sh
cp -r /path/to/my-skill ~/.orca-skill-library/skills/
```

然后在面板里打开需要的 skill。**新对话一定生效，已打开的通常要重开**。

完整的安装说明、插件设置和错误码对照：[docs/INSTALL.md](docs/INSTALL.md)。

## 命令行速查

面板能做的事命令行都能做，适合脚本和终端里用：

```sh
orca-skill --workspace <路径> list                           # 库里的 skill 和开关状态
orca-skill --workspace <路径> enable my-skill                # 四个智能体都启用
orca-skill --workspace <路径> enable my-skill --agents claude,codex
orca-skill --workspace <路径> disable my-skill
orca-skill --workspace <路径> disable my-skill --modified trash  # 副本被改过时：trash 移到回收站，keep 保留为项目私有
orca-skill install https://github.com/<owner>/<repo>          # 检测仓库里的 skill
orca-skill tags my-skill "01 开发协作"                        # 设置分类
orca-skill global set "01 开发协作" on                        # 把分类设为全局
orca-skill global skill my-skill off                         # 只关掉这一个（on 恢复）
orca-skill doctor --fix                                      # 检查并修复链接
orca-skill remove my-skill                                   # 移入回收站
orca-skill trash restore <id>                                # 从回收站还原
```

安装脚本把 CLI 放在 `~/.orca-skill-library/bin/orca-skill`，不会改 `PATH`。所有命令都支持 `--json`，
完整协议见 [docs/cli-protocol.md](docs/cli-protocol.md)。

## 服务器 ↔ Windows 同步

```powershell
# 服务器 → 本机 Windows
powershell -ExecutionPolicy Bypass -File scripts\sync-from-server.ps1 -Server user@your-server
# 本机 Windows → 服务器
powershell -ExecutionPolicy Bypass -File scripts\sync-to-server.ps1 -Server user@your-server
```

源端覆盖目标端，被覆盖的旧版本进目标端回收站。常用参数：`-DryRun`（只预览）、`-AddOnly`（只补缺）、
`-SyncGlobal`（连全局分类一起同步）、`-Prune`（清理源端已删除的 skill）。

## 仓库结构

```
cli/          orca-skill 命令行（源码在 cli/src/，打包为单文件 cli/orca-skill.mjs、零依赖）及测试
plugin/       Orca 插件：面板界面、worker、自带的一份 CLI
scripts/      服务器/Windows 安装脚本、同步脚本、图片生成脚本
docs/         安装指南、方案设计、CLI 协议
```

## 开发

```sh
node --test 'cli/test/*.test.mjs'      # CLI 测试
node cli/test/support/run-as-windows.mjs  # 在 Linux 上按 Windows 的限制跑 CLI 测试（无符号链接、无 POSIX 权限、NTFS 文件编号）
orca plugin test plugin --json         # 插件测试（需要本机有 orca CLI）
node scripts/bundle-cli.mjs            # 改完 cli/src 后重新生成 cli/orca-skill.mjs 和 plugin/cli/orca-skill.mjs
node scripts/readme-images.mjs         # 重新生成 docs/images 里的示意图
node scripts/promo-video.mjs           # 重新生成 docs/media 里的宣传视频（需要 ffmpeg）
```

更多：[方案与架构](docs/PLAN.md) · [插件实现说明](plugin/README.md)

## 许可证

[MIT](LICENSE)。各智能体图标归其所有者，仅用于标注对应的启用按钮。
