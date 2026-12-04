# `mqdh status` 持久化更新视图（app-harness#16 切片）

Date: 2026-11-30. Branch: `codex/issue-16-status-update`.
Baseline: `28df81ee11d2dccc0a1a2606394c477ff7b09987`（main）。

## 交付

- `MdhStatus` 新增 `update: UpdateState`（读取已持久化的更新状态，不触网）；
  `MdhRuntime.status()` 返回它。
- `mqdh status --json` 输出 `update` 字段；文本输出新增
  `update: channel=… checked=… available=… latest=… [error=…]`。
- `DISTRIBUTION.md` §4 区分只读状态视图与显式 `update check`（后者才触网）。
- 测试：`cli.test.ts` 断言空安装下 `update.schema`/`channel`/`checked_at`/
  `latest` 与文本行。

## 验证（本机，Linux x86_64 / glibc 2.43）

```text
pnpm run typecheck → 5/5 PASS
node --import tsx/esm --test packages/marqdo/harness/tests/cli.test.ts → 6 pass
node --import tsx/esm --test packages/marqdo/harness/tests/*.test.ts → 77 pass / 3 skipped
```

## 边界

- 只读持久化状态；不刷新、不提示、不下载、不安装，不执行 E09 通知/对账。
- 未创建 release/tag；真实 Gitea 反馈提交与浏览器端到端仍 UNVERIFIED。
