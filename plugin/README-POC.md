# Skill Sync T0 验证指南（本地 Orca 客户端）

本插件用于验证本地 Orca 客户端的插件 worker 能否通过 `terminal.create` / `terminal.read` / `terminal.close` 在配对服务器的工作区中执行命令并取回输出。

## 1. 在本地电脑获取代码并加载插件

```sh
git clone https://github.com/klaycuwy/orca-skill-sync.git
cd orca-skill-sync && git checkout t0-poc
orca plugin dev load ./plugin --json
```

> 首次加载时 Orca 会返回 `approval_required` 并列出本插件申请的 4 项权限及带 `--approve <fingerprint>` 的命令：
> - `workspace:read`（读取当前聚焦工作区与工作区列表）
> - `terminal:send`（在工作区打开终端执行探针命令并关闭该终端）
> - `terminal:read`（读取该终端的输出）
> - `storage:own`（保存最近一次探针结果）
>
> 请核对这 4 项权限与 `trusted-worker` 执行模式无误后，按 Orca 提示的 `--approve <fingerprint>` 命令批准加载。

## 2. 运行探针

1. 在本地 Orca 客户端中，切换并聚焦到配对服务器上的工作区 **`orca skill`**。
2. 在右侧边栏打开 **Skill Sync** 面板（也可运行 `orca plugin open local.skill-sync --panel skill-sync`）。
3. 点击 **Run probe** 按钮，等待数秒完成。
4. 将面板里显示的结果（Status、Workspace、Host ID、Path、Elapsed 与 Captured output / 错误信息）复制反馈即可。

## 3. 验证成功的标志

- **Status**：`ok`
- **Host ID**：以 `runtime:` 开头
- **Captured output** 中包含：
  - 当前工作区路径（`/home/klaycuwy/orca/projects/orca skill` 或对应 worktree 路径）
  - Node 版本（如 `v24.x.x`）
  - 服务器主机名（`uname -n` 输出为 `klaycuwy-QiTianM520-D198`）
- 探针打开的临时终端会自动关闭。

## 4. 卸载开发插件（验证结束后）

```sh
orca plugin dev unload ./plugin --json
```
