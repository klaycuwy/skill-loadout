# Skill Loadout（技能装配，v1.1.0）

在 Orca 的同一个工作区里，让 Claude Code、Codex、Antigravity、CodeBuddy 共用一套 skill：
在侧边栏面板里开关某个 skill，四个智能体同步生效；只影响当前工作区，不影响其他工作区，也不影响本地电脑。

## 两个部分

- **CLI `orca-skill`**（`cli/orca-skill.mjs`，Node.js 20+，零依赖）
  管理 `~/.orca-skill-library/skills/` 里的共享库，按工作区在 `.claude/skills`、`.agents/skills`、`.agent/skills`、`.codebuddy/skills`
  下建立或删除指向库的软链接/硬链接镜像（Windows 本机工作区统一使用硬链接/复制镜像模式，无需管理员权限），并把开关记录写进该工作区的 `.orca-skills.json`。可以用 `install <GitHub 链接>` 从公开 GitHub 仓库检测并安装 skill（面板右上角的 ＋）。支持用 `enable <name> --agents claude,antigravity,codebuddy,codex` 仅对指定智能体启用（单独选 Antigravity 时写入 `.agent/skills`），支持用 `global set <分类> on|off` / `global sync` 将整个分类同步到用户级全局目录（`~/.claude/skills`、`~/.codebuddy/skills`、`~/.agents/skills`），以及完整的 **Skill 回收站**（`remove` 删除后自动暂存到 `~/.orca-skill-library/.trash/` 并保留原分类，`trash list|restore|delete|empty` 支持随时还原或彻底清理），同时绝不触碰非本工具管理的已有目录。
- **本地 Orca 插件**（`plugin/`，`trusted-worker`，可从 Orca 插件市场安装：`klaycuwy.skill-loadout`）
  在 Orca 客户端提供 **Skill Loadout** 面板：对远程 Linux/macOS 服务器工作区通过本地 `orca` 命令执行服务器上的 `orca-skill`；对 **Windows 本机工作区**直接在本机以 Node 子进程/同进程调用插件自带的 `cli/orca-skill.mjs`（与仓库根目录的 `cli/orca-skill.mjs` 保持一致，改完 CLI 后运行 `node scripts/bundle-cli.mjs` 同步） 管理本机 `%USERPROFILE%\.orca-skill-library` 技能库（无需打开终端标签页）；面板右上角提供带数量角标的回收站入口，可一键查看、还原或彻底删除已删 skill；并配套 `scripts/sync-from-server.ps1` 与 `scripts/sync-to-server.ps1` 支持服务器 ↔ 本机双向同步 skills 与分类。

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

## 许可证

[MIT](LICENSE)
