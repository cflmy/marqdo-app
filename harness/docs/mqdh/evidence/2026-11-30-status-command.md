# `mqdh status` 生态版本视图（app-harness#16 切片）

Date: 2026-11-30. Branch: `codex/issue-16-status-view`.
Baseline: `a1517652c29ac51357275661a59e7814b596efc8`（main）。

## 交付

- 新增只读产品命令 `mqdh status [--json]`：一次输出应用版本/home/workspace、平台与 Node、运行时候选版本、生态环境 id、Bundle 版本/模块数/摘要、已安装 Tool 版本、market/knowledge 计数与 privacy 常量；JSON schema `marqdo.mqdh.status`（`schema_version: 1`）。
- `scripts/mqdh.mjs` 的产品命令集合加入 `status`（避免落到 DSH 转发）；HELP 更新。
- `docs/mqdh/ARCHITECTURE.md` 产品命令列表更新。
- 测试：`packages/marqdo/harness/tests/cli.test.ts` 新增 `status` JSON/文本断言（未安装生态时如实显示 not installed/false）。

## 验证（本机，Linux x86_64 / glibc 2.43）

```text
$ node --import tsx/esm --test packages/marqdo/harness/tests/cli.test.ts
6 pass, 0 fail
```

该命令只读现有 `MdhRuntime.status()` 状态，不触发安装/网络/更新；不是 #16 的
“最新版本/发布说明/下载入口”完整生态版本检查，那部分保持 UNVERIFIED。未运行
完整组件测试，组件 CI 结果以平台为准。
