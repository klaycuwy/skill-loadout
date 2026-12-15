# Orca Loadout（技能装配）

在 Orca 的同一个工作区里，让 Claude Code、Codex、Antigravity、CodeBuddy 共用一套 skill：
在侧边栏面板里开关某个 skill，四个智能体同步生效；只影响当前工作区，不影响其他工作区，也不影响本地电脑。

## 两个部分

- **服务器端 CLI `orca-skill`**（`cli/orca-skill.mjs`，Node.js 20+，零依赖）
  管理 `~/.orca-skill-library/skills/` 里的共享库，按工作区在 `.claude/skills`、`.agents/skills`、`.agent/skills`、`.codebuddy/skills`
  下建立或删除指向库的软链接/硬链接镜像，并把开关记录写进该工作区的 `.orca-skills.json`。可以用 `install <GitHub 链接>` 从公开 GitHub 仓库检测并安装 skill（面板右上角的 ＋）。支持用 `enable <name> --agents claude,antigravity,codebuddy,codex` 仅对指定智能体启用（单独选 Antigravity 时写入 `.agent/skills`），以及用 `global set <分类> on|off` / `global sync` 将整个分类同步到服务器用户级全局目录（`~/.claude/skills`、`~/.codebuddy/skills`、`~/.agents/skills`）并对所有工作区生效，同时绝不触碰非本工具管理的已有目录。
- **本地 Orca 插件**（`plugin/`，`trusted-worker`）
  在 Orca 客户端提供 **Loadout** 面板。它只调用本地 `orca` 命令，在服务器工作区里执行 `orca-skill` 并读回结果，
  自身不读写服务器文件。

## 文档

- [安装与使用（中文，含 Windows 本地插件）](docs/INSTALL.md)
- [方案与架构](docs/PLAN.md)
- [CLI 与插件协议](docs/cli-protocol.md)

## 运行测试

```sh
# CLI 单元测试（在仓库根目录）
node --test 'cli/test/*.test.mjs'

# 插件测试（需要本机装有 orca CLI）
orca plugin test plugin --json
```
