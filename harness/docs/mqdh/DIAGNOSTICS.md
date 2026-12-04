# 诊断与 Issue 提交

实现：`packages/mqdh-harness/src/diagnostics/`；命令：`mqdh report ...`；Web：`/mqdh` 的“诊断报告”页；也有只读 `/mqdh/api/diagnostics` 预览。

原则：**错误默认只记录在本地；用户核对脱敏后的完整内容并明确确认后才发送。** 没有遥测、崩溃自动上传或后台发送。

## 1. 捕获点

| 来源 | code 前缀 | 已接入 |
| --- | --- | --- |
| Bootstrap | `bootstrap.*` | 失败统一经 `DiagnosticsSink.capture` |
| 生态安装 | `bootstrap.install_failed` | 经 Bootstrap 汇总 |
| 网络 | `bootstrap.network_*`、`submit_*` | 结构化 `NetworkError` |
| Web | `web.request_failed` | 路由未预期异常（4xx 不记录） |
| 应用更新 | `update.*` | CLI/Web 抛出稳定错误码 |
| 知识 | `bootstrap.knowledge_failed` | 引导 smoke 与 repair |
| CLI 执行 | 既有运行证据 | 证据记录 run_id/Analysis；报告可引用 |

模型文本、知识正文不能触发报告或提交；提交入口不注册为模型工具。

## 2. 本地报告

`MQDH_HOME/evidence/reports/<report_id>/`（目录 0700，文件 0600）：

```text
report.json      schema/version、report_id、fingerprint、occurrences、identity、
                 error{code,area,phase,message,cause_chain}、detail、reproduction、
                 evidence{run_id,analysis_digest,asset_sha256}、redaction、target、attachments、status、issue
summary.md       用户可读摘要与脱敏字段
attachments/     用户显式选择的附件（≤4 MiB/个，上传时再次校验路径）
```

`MQDH_HOME/evidence/reports/index.json` 保存轻量索引、提交时间与去重信息。相同 fingerprint 在 24h 内只保留一个报告并累加 `occurrences`；不同消息中的数字/长十六进制会归一化后再计算指纹。

## 3. 脱敏

写入前执行（`redact.ts`）：

- `MQDH_HOME` → `$MQDH_HOME`，工作区 → `$WORKSPACE`，用户 home → `$HOME`；
- 主机名 → `$HOST`，用户名 → `$USER`；
- 环境变量中名称匹配 token/secret/password/credential/api_key/private_key 的值 → `$SECRET`（公开发行公钥除外）；
- `authorization: …`、`token=…`、URL userinfo → `$REDACTED`；
- 对象中敏感键整项删除，记录 `fields_removed`；深度 8、数组 100、字符串 8 KiB 上限；
- cause chain 最多 5 层，每层同样脱敏。

Issue 正文不含私人知识正文、完整会话、模型密钥或真实网络凭据；只保留错误码、阶段、版本/SHA、平台、协议、命令形状与最小证据引用。

## 4. 提交

```sh
mqdh report list [--json]
mqdh report show <id> [--json]
mqdh report export <id> --out <dir>
mqdh report submit <id> --confirm [--repo owner/name] [--title ...] [--body ...] [--attach name]... [--offline]
mqdh report token --stdin        # 从 stdin 读取 token，不进入 argv
mqdh report delete <id> --confirm
```

Web 预览会返回将发送的**完整 title/body**，用户可编辑；必须勾选确认。若输入 token，则保存到 `MQDH_HOME/config/credentials.json`（0600）。

规则：

- 默认目标由区域路由：CLI→`cflmy/marqdo-cli`、knowledge→`cflmy/marqdo-knowledge`、view→`cflmy/marqdo-view`、app/bootstrap/network/update/web→`cflmy/marqdo-app-harness`、stdlib/ext→对应组件仓（提供 subject 时）否则治理仓。
- 目标仓库可用 `--repo` 修改，但必须匹配 `owner/name`；实际权限由 Gitea 返回的错误展示。
- 同 fingerprint 在 24h 内已有 Issue 时，追加评论而不是新建；无 Issue URL 时只本地计数。
- 每用户每小时最多 5 次提交（可配置）；超限提示本地保留。
- 离线提交只入队（`status=queued`），恢复后由用户再次确认发送。
- 创建成功后把 issue URL 写回报告与索引；附件上传失败不回滚 Issue，逐项返回错误。
- 附件只从报告目录读取，拒绝越界/符号链接/超 4 MiB；上传使用 multipart。

## 5. 安全

- 只有 HTTPS；目标 host 受出口策略（`purpose=issue`）与配置约束；证书校验不可关闭。
- token 不出现在 URL、报告、审计、日志、Issue 正文或 Web 响应；审计不记录请求头。
- 提交必须 `confirm: true`，且 Web 再要求勾选；没有后台/定时发送。
- 删除报告不会撤回已提交 Issue（界面与文档均提示）。
- 目标仓库与 token 由用户提供；应用不持有跨仓写权限，不自动代表用户建单。

## 6. 验收

`tests/diagnostics.test.ts` 真实本地 HTTP Gitea 替身覆盖：脱敏（路径/token/敏感键）、去重计数、显式确认、token 私有保存且不回显、新建议题、同指纹评论、附件上传与越界拒绝、离线队列、小时限额、删除/导出、无 token 时不发请求。

未验证：真实公网 Gitea 组织权限差异、企业 broker、Issue 模板/标签在各仓的最终形态、Web 文件选择上传（当前附件通过 CLI/导出准备）。
