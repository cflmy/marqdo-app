# Marqdo Harness 文档

产品级 AI 可读入口：[index.mq.md](index.mq.md)（定位、架构地图、能力地图、任务导航、关键不变量与真实验收入口；先读这里）。本列表只是文档索引；唯一现状仍是 [STATUS.md](STATUS.md)，领域细节只在各自权威文档维护。

| 文档 | 内容 |
| --- | --- |
| [index.mq.md](index.mq.md) | **产品入口（AI 可读）**：定位/上游隔离/架构与能力地图/任务导航/关键不变量/验收入口 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 产品边界、包结构、数据布局、执行与安全模型 |
| [ECOSYSTEM.md](ECOSYSTEM.md) | 生态目录的发现、浏览与安装边界 |
| [WIKI.md](WIKI.md) | CFLMY Wiki 官方知识插件、提示词边界与安全/失败行为 |
| [MARKET.md](MARKET.md) | 动态来源、市场索引、用户级能力存储与项目导入合同 |
| [READER.md](READER.md) | 复用 Marqdo View 的文稿/知识只读阅读桥与隔离合同 |
| [NETWORK.md](NETWORK.md) | 默认出口、代理/镜像/离线、审计与拒绝码 |
| [BOOTSTRAP.md](BOOTSTRAP.md) | 首次启动状态机、`doctor`/`repair`、离线与失败处理 |
| [DIAGNOSTICS.md](DIAGNOSTICS.md) | 本地脱敏报告、去重/限额与显式 Issue 提交 |
| [TAURI.md](TAURI.md) | 桌面壳、后端生命周期、安全边界、三平台安装器（唯一现行桌面规范） |
| [CI.md](CI.md) | GitHub Actions 第二远程 CI/CD、Gitea 权威与发布回传（唯一现行 CI 规范） |
| [DISTRIBUTION.md](DISTRIBUTION.md) | 平台矩阵、安装布局、发行清单、更新/回退 |
| [RELEASING.md](RELEASING.md) | 构建、签名、发布与发布后验证 |
| [STATUS.md](STATUS.md) | 唯一现状与门禁矩阵（PASS/PARTIAL/UNVERIFIED） |
| [UPSTREAM.md](UPSTREAM.md) | DSH 远端、同步规则、许可 |
| [upstream-delta.md](upstream-delta.md) | 对上游文件的全部修改 |
| [evidence/](evidence/) | 可复核的命令、SHA、摘要与结果 |

产品入口：`scripts/mqdh.mjs`（安装后命令 `mqdh`）。唯一产品 profile：`mqdh`。工作台：`/mqdh`。
