# 上游同步与许可

## 远端

| 远端 | URL | 用途 |
| --- | --- | --- |
| `origin` | `https://github.com/cflmy/marqdo-app/blob/main/harness/.git` | 下游权威源码、工单与发布 |
| `upstream` | `https://github.com/cflmy/deepseek-harness.git` | DSH 权威镜像，跟踪 `master` 与 `dsh-v*` 标签 |

GitHub 官方仓库（`deepseek-ai/deepseek-harness`）只作为审计与回馈来源，不进入父仓 `.gitmodules`，也不作为构建时的隐式输入。

## 固定基线

当前 DSH 基线是 `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`（`dsh-v0.2.3-alpha.2`），唯一记录在 `packages/marqdo/harness/package.json` 的 `dshUpstreamSha` 字段；发行清单与发布证据从该字段读取。同步上游时在同一个提交更新该字段、测试与证据，不另建版本表。

## 同步规则

1. `main` 是已接受的下游组合；不得自动合并或自动推送上游变更。
2. 一次同步使用正常 `git merge`，分支名 `sync/dsh-<短 SHA>`；冲突解决与影响范围写入 PR。
3. 同步先跑上游相关 gate，再跑 `scripts/ci.sh`；API 破坏性变化只更新唯一现行适配器，不维护旧版兼容分支。
4. 所有对上游文件的修改先登记 [upstream-delta.md](upstream-delta.md)；通用缺陷优先向上游回馈。
5. 上游安全修复优先评估；同步失败可暂缓并保留当前可用发行。
6. 用户安装的 Marqdo 运行时与 DSH 应用升级相互独立：应用升级不改变 `MQDH_HOME/ecosystem`，运行时升级不要求重建应用。

## 许可

- 上游代码、本仓库新增代码与文档采用 MIT；根 Marqdo 的 Apache-2.0 不替换上游许可。
- 保留 `LICENSE`、`THIRD_PARTY_NOTICES.md` 与上游署名。
- 下游包使用 `@marqdo/*` 名称、`mqdh` 命令与独立发行地址；不得向官方 DeepSeek 包名或发布渠道上传制品。
