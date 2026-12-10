# 首次启动引导

实现：`packages/mqdh-harness/src/bootstrap/manager.ts`；命令：`mqdh bootstrap`、`mqdh doctor`、`mqdh repair`；Web：`/mqdh` 的“首次启动”页。应用自身不携带 Marqdo 源码或二进制。

## 1. 状态与文件

| 文件 | 内容 |
| --- | --- |
| `MQDH_HOME/config/bootstrap.json` | 唯一的引导状态：status/phase/steps/candidate/environment/tools/smoke/last_error/evidence |
| `MQDH_HOME/config/product.json` | 首次完成标记：产品、应用版本、通道、环境 ID |
| `MQDH_HOME/config/bootstrap.lock` | 单实例锁 |
| `MQDH_HOME/evidence/bootstrap/*.json` | 每次终态证据（0600） |

状态：`never → running → ready | degraded | failed`。`degraded` 表示运行时已激活但某个默认 Tool 失败或跳过；`failed` 表示没有激活新环境，旧环境保持可用。

## 2. 步骤

```text
platform     检测 target/glibc/Node/磁盘/bwrap/CA；不支持或磁盘不足 fail-closed
home         清理未激活 staging；检查 current 环境结构
candidate    release：按通道解析最新 CLI；offline：校验本地归档
download     真实字节进度；中断后重启先清理 staging 再重来
activate     摘要/tag/source/平台/RELEASE_INFO/Bundle/协议校验 → 解包 → CLI smoke → 原子切换
smoke-runtime  在候选内真实 check + call，要求 Observation completed 且值为 120
tools       默认安装 knowledge、view Tool（受信任 Release → tool.json → CLI tool install）
smoke-knowledge  在已激活环境真实 compile + query，要求 mode=compiled 且命中>0
onboard     写 product.json，记录终态证据
```

`smoke-runtime` 在切换 `current.json` 之前执行；失败不会激活候选。`smoke-knowledge` 在激活后执行，失败或 Tool 缺失只把状态标为 `degraded`，并明确披露 locator 模式，不回滚可用运行时。

## 3. 幂等、恢复与并发

- 运行时已就绪但默认 Tool 安装失败时，下一次启动会在 5 分钟冷却后自动重试 Tool 安装，不需要用户先发现 `--force`。若公开快照中的 Tool 版本仍被当前 CLI 拒绝，状态保持 `degraded` 并保留真实错误码。

- 已有 `status=ready`、环境结构健康且 knowledge Tool 已安装时，第二次 `bootstrap` 只校验并写完成标记，不访问网络（实测约 0.2s）。
- `--force` 忽略复用，重新执行完整事务。
- `bootstrap.lock` 保证单实例；生态安装另有 `install.lock`，两个事务不能并发改 `current.json`。
- 启动时清理 `ecosystem/staging` 下未激活目录；不会把未验证 staging 当作已安装。
- `current.json` 只在全部校验与 smoke 通过后原子替换；失败保留旧环境与回退目标。

## 4. 通道

`--channel stable` 只接受 Gitea 非 prerelease；当前 CLI 只有 rc 发行，因此会回退到最新 beta 并在状态与证据中写 `runtime_channel: "beta-fallback"`，不伪装成 stable。`--channel beta` 直接接受 prerelease。应用自身的更新通道见 [DISTRIBUTION.md](DISTRIBUTION.md)，两者不共用候选。

## 5. 离线

`mqdh bootstrap --offline <dir>`（或 `MQDH_BOOTSTRAP_OFFLINE`）从本地目录安装：

- 运行时归档名必须匹配 `marqdo-<version>-<target>.tar.gz`；有 `.sha256` 则使用，否则本地计算摘要并记录。
- Tool 归档为 `marqdo-knowledge-...`/`marqdo-view-...`；缺失时标记 `skipped` + `bootstrap.offline_tool_missing`。
- 解包后仍校验 `SOURCE_SHA`、`RELEASE_INFO.json`、二进制摘要、Bundle digest、Analysis 3/Observation 1 与真实 smoke；离线不等于放宽校验。

## 6. 失败处理

| 失败 | code | 行为 |
| --- | --- | --- |
| 平台不支持 | `bootstrap.platform_unsupported` | 不下载 |
| 磁盘不足 | `bootstrap.disk_insufficient` | 不写 staging |
| 下载/摘要/大小 | `bootstrap.<network code>` / `bootstrap.install_failed` | 清理 staging，不切换 |
| smoke 失败 | `bootstrap.smoke_failed` | 不激活候选 |
| Tool 失败 | `bootstrap.<release/ecosystem code>` | 运行时保留，状态 degraded |
| 知识 smoke | `bootstrap.knowledge_failed` | 状态 degraded，保留真实 index 状态 |

失败会调用诊断存储生成脱敏本地报告，`report_id` 写入 `last_error`。CLI 退出码：`failed` 为 1，`degraded` 为 0（运行时可用但披露缺项）。

## 7. doctor 与 repair

`mqdh doctor --json` 输出应用版本、安装根、平台、磁盘、网络配置与最近出口、运行时/Bundle/协议/Tool、引导状态、最近错误和逐项检查；`overall` 为 `ok|warn|fail`。

`mqdh repair --json` 只做：

1. 清理 staging；
2. 检查 current 环境 CLI/RELEASE_INFO/Bundle 结构（不删除、不切换）；
3. 对每个启用集合真实重编索引；
4. 用实际状态重写 `bootstrap.json`。

不删除用户知识、不删除 current/回退环境、不安装或升级运行时。环境损坏时返回 `needs_install` 并提示运行 `mqdh bootstrap`。

## 8. 验收

真实证据（`MQDH_TEST_INSTALL=1`，本机 Linux x86_64）：

```sh
node --import tsx/esm --test packages/marqdo/harness/tests/bootstrap.test.ts
# ready；CLI rc.6；Bundle db905508…；knowledge/view 安装；smoke value=120；knowledge mode=compiled hits=3；二次复用；doctor ok；repair repaired
```

未验证：macOS/Windows 首次启动、第二台干净主机、真实弱网/断网、大文件续传、企业代理下的引导。
