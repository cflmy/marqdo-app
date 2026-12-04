# 应用更新检查展示发布说明/官方下载/已知限制（app-harness#16 切片）

Date: 2026-11-30. Branch: `codex/issue-16-update-notes`.
Baseline: `eceb13a70a723d8623cbf7f4b1b6979bdc303680`（main）。

## 交付

- `release/gitea.ts`：可信 Gitea Release 的 `body` 进入候选（截断 8192 字节，空值 null）；`AppReleaseCandidate.notes` 与 `browser_url` 明确。
- `distribution/updater.ts`：`UpdateCandidate` 新增 `notes` 与 `release_url`；持久化 `UpdateState.latest` 携带二者。
- CLI `mqdh update check` 文本输出新增 `published`/`download`（官方资产 URL）/`release`（Release 页面）/`known limits`/`release notes`；JSON 已直接包含这些字段。
- 文档：`DISTRIBUTION.md` §4 更新检查字段、`RELEASING.md` §7 发布说明唯一来源（Gitea Release body，不另建清单）。
- 测试：`updater.test.ts` 的 fake Gitea Release 带 body，断言 `latest.notes` 与 `latest.release_url`。

## 验证（本机，Linux x86_64 / glibc 2.43）

```text
node --import tsx/esm --test packages/marqdo/harness/tests/updater.test.ts
  3 pass, 0 fail
node --import tsx/esm --test packages/marqdo/harness/tests/*.test.ts
  77 pass, 0 fail, 3 skipped
pnpm run typecheck → 5 passed, 0 failed
```

## 边界

- 发布说明来自可信 Release body，显示为数据；不执行、不解析为指令，不冒充“更新说明已验证”。
- 仍不是完整生态（CLI/View/Tools/Bundle/Knowledge）的最新版本聚合；E09 通知/对账仍 UNVERIFIED。
- 未创建 release/tag；未运行浏览器/真实 Gitea 端到端。
