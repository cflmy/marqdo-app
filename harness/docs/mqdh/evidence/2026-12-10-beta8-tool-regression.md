# beta.8 工具、插件与会话/项目能力回退诊断（2026-12-10）

用户安装 `3.1.0-beta.8` 后反馈：插件相关入口、会话/项目能力像是回退到 beta.7 之前。实际不是源码回退，而是 **beta.8 将 CLI 升到 `3.1.1-beta.2`，但公共快照仍提供旧 Knowledge/View Tool**；旧 Tool 的 `tool.json` 带已退役的 `schema_version`，当前 CLI 拒绝安装，导致默认工具缺失，进而使知识编译、阅读、会话/项目与工具入口不可用。

## 根因证据

beta.8 首次启动的 `config/bootstrap.json`（真实运行）：

```json
{
  "status": "degraded",
  "steps": [
    { "id": "activate", "status": "ok", "detail": "cli-3.1.1-beta.2-…" },
    { "id": "smoke-runtime", "status": "ok", "detail": "验证通过（示例结果 120）" },
    { "id": "tools", "status": "failed", "detail": "knowledge=failed · view=failed" },
    { "id": "smoke-knowledge", "status": "skipped", "code": "bootstrap.knowledge_locator" }
  ],
  "tools": {
    "knowledge": {
      "status": "failed",
      "detail": "tool install failed: error: tool.manifest_retired_version: tool.json carries `schema_version`, which the current contract does not define; remove it, keep `schema: \"marqdo.cli-tool\"` and declare the capabilities you need under `requires.protocols`"
    }
  }
}
```

公共快照 revision 17 仍把 `knowledge 3.1.0-beta.2`、`view 3.1.0-beta.1/0.3.1` 作为最新可用 Tool；这些归档的 `tool.json` 带旧 `schema_version`，被当前 CLI 拒绝。公共快照没有收录已发布的 `knowledge/view 3.1.1-beta.1`，而这两个版本的 `tool.json` 已使用当前 `requires.protocols` 能力声明。

## 修复

1. **公共快照 revision 18** 增加 `knowledge-v3.1.1-beta.1`、`view-v3.1.1-beta.1` 的三平台归档（Linux/Windows/macOS），bootstrap 因此选择兼容版本。官网数据与根数据 Release `v3.1.0-beta.8` 已更新；产品版本不变。
2. **Bootstrap 自动重试**：运行时已就绪但默认 Tool 安装失败时，后续启动在 5 分钟冷却后自动重试 Tool 安装，不再要求用户先发现 `--force`（harness PR #74）。
3. **现有 beta.8 立即恢复**：在 `/mqdh → 应用维护` 点击「补装默认工具」，或执行：

```sh
mqdh bootstrap --force
```

## 实测

- 公共快照 revision 18 + 全新 `MQDH_HOME`：bootstrap `ready`，`tools knowledge=ok view=ok`，`smoke-knowledge mode=compiled hits=3`。
- `/mqdh` 能力与扩展：`2 个内置工具已注册（knowledge、view）`。
- 现有 degraded `MQDH_HOME`（beta.8 首次启动失败）打开 `/mqdh` 点击「补装默认工具」：同一页面恢复为 `knowledge、view` 已注册；无需重装应用。
- 现有 degraded 环境执行 `mqdh bootstrap --force`：`ready`，tools ok，knowledge smoke compiled hits=3。

## 边界

- 插件管理页本身仍按 `allowPackageInstall:false` 显示；本次回退是 Tool 安装失败，不是插件页源码被删。
- 自动重试代码进入下一应用构建后才对已安装 beta.8 生效；当前 beta.8 可用 UI 按钮或 `--force` 立即恢复。
- Windows/macOS 使用同一公共快照中的对应 Tool 归档；本次未在原生 Windows/macOS 重新执行该恢复路径，保持 `UNVERIFIED`。
