# Orca Skill 同步

在 Orca 的同一个工作区里，让 Claude Code、Codex、Antigravity、CodeBuddy 共用一套 skill：
在侧边栏面板里开关某个 skill，四个智能体同步生效；只影响当前工作区，不影响其他工作区，也不影响本地电脑。

## 两个部分

- **服务器端 CLI `orca-skill`**（`cli/orca-skill.mjs`，Node.js 20+，零依赖）
  管理 `~/.orca-skill-library/skills/` 里的共享库，按工作区在 `.claude/skills`、`.agents/skills`、`.codebuddy/skills`
  下建立或删除指向库的软链接，并把开关记录写进该工作区的 `.orca-skills.json`。
- **本地 Orca 插件**（`plugin/`，`trusted-worker`）
  在 Orca 客户端提供 **Skill Sync** 面板。它只调用本地 `orca` 命令，在服务器工作区里执行 `orca-skill` 并读回结果，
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
