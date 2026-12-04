# 反馈提交真实 Gitea 端到端（app-harness#16 §9）

Date: 2026-12-01. Branch: `codex/issue-16-feedback-e2e`.
环境：本机 Linux x86_64；真实 Gitea `git.cflmy.cn`；私有测试仓
`cflmy/mqdh-feedback-e2e`（仅用于验收，不是产品仓）；真实 token 只在本地
git 忽略环境文件与进程环境，不写入仓库/日志/报告。

## 1. 真实链路

1. 在隔离 `MQDH_HOME` 中用产品运行时捕获一条脱敏诊断报告
   （area=`app`、code=`e2e.feedback_probe`，不含凭据/私有数据）。
2. `mqdh report token --stdin` 保存 token 到私有凭据文件（0600）。
3. `mqdh report submit <id> --repo cflmy/mqdh-feedback-e2e --confirm --json`
   通过真实 Gitea API 创建 Issue。

```json
{
  "report_id": "2026-12-01-04-09-09-f990188d",
  "status": "submitted",
  "repository": "cflmy/mqdh-feedback-e2e",
  "issue_url": "https://github.com/cflmy/mqdh-feedback-e2e/issues/1",
  "comment": false,
  "attachments_uploaded": [],
  "attachment_errors": []
}
```

Issue #1 标题 `[app] e2e.feedback_probe: …`，正文含错误码/阶段/现象/预期、
应用/平台/Node/运行时/Bundle/Tool 身份、本地报告 id 与脱敏环境；不含凭据值。

## 2. 负例与队列

- **重复指纹**：再次提交返回 `"status":"deduplicated"`、
  `issue_url` 同上、`"comment":true`，真实追加评论而非新建 Issue。
- **无效/无权限仓库**：`--repo cflmy/definitely-missing-repo` 返回
  `Gitea API returned 404: not found`，退出码 1，不写回成功 URL。
- **离线队列**：`--offline --confirm` 返回 `"status":"queued"`、`issue_url:null`；
  队列恢复提交仍需用户再次确认（CLI 设计），本轮未执行恢复。

## 3. 状态更新

- `DIAG-03` 从“PASS（替身）”更新为 **PASS（真实 Gitea + 替身）**：真实公网
  Gitea 创建 Issue/去重评论/404 失败路径已验证；测试仓为私有夹具。
- `DIAG-05` 仍 **PARTIAL**：真实 Bootstrap/知识/CLI 失败样本与附件 multipart
  真实上传、离线恢复全流程未全部演练，不写成 PASS。

## 4. 边界

- 私有测试仓 `cflmy/mqdh-feedback-e2e` 仅作验收夹具；Issue #1 保留作为证据。
- 未创建产品 tag/Release；未自动上传任何用户数据；token/报告不含凭据。
