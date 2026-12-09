# @knowledge MQDH 产品入口

Marqdo Harness（MQDH）是 Marqdo 生态的官方单用户应用：安装并校验 Marqdo 运行时与默认 Bundle/Tools，通过公开 CLI 契约执行 `.mq.md` 文稿，维护私人本地知识，并保存可复核的运行证据。本文件是**产品层唯一的 AI 可读入口**：只做定位、导航、关键不变量与验收入口，不复制领域正文。

## 上游隔离

本仓库是 DeepSeek Harness（DSH）的下游 fork。**上游 DSH 文档不是 MQDH 产品规范**：产品规范只在本仓 `docs/mqdh/` 与本文。上游远端、许可与同步规则见 [UPSTREAM.md](UPSTREAM.md)；对上游文件的每一处修改都必须登记在 [upstream-delta.md](upstream-delta.md)。不得重建/复制上游文档，不得把上游文档改成第二套产品规范；产品特化优先通过 bundle patch 与公开 seam 完成。

## 产品定位与边界

- 用户：希望在本地运行 Marqdo 文稿、复用 View 阅读、保存私人知识的单用户。
- 本仓承担：应用壳与 `/mqdh` 工作台、首次启动 Bootstrap、生态安装/更新、文稿执行入口与审批、阅读桥、私人知识、诊断/反馈路由、发行打包、上游同步。
- 本仓不承担：CLI/语言语义、默认 Bundle 内容、扩展业务实现、知识检索实现、文稿渲染与静态包格式（由 `marqdo-cli`、标准库/扩展仓、`marqdo-knowledge`、`marqdo-view` 等按各自合同提供）；不提供多用户账号、遥测或静默上传。
- 权威边界与包结构见 [ARCHITECTURE.md](ARCHITECTURE.md)；生态安装边界见 [ECOSYSTEM.md](ECOSYSTEM.md)。

## 架构地图

- 唯一产品启动器：`scripts/mqdh.mjs`；唯一 profile `mqdh`（`packages/marqdo/bundle/`）。
- 产品插件与服务：`packages/marqdo/harness/src/`，按能力分为 `bootstrap/`、`cli/`、`core/`、`diagnostics/`、`distribution/`、`ecosystem/`、`execution/`、`knowledge/`、`market/`、`network/`、`platform/`、`reader/`、`release/`、`tools/`、`version/`、`web/`、`workspace.ts`。
- 首次启动状态机、`doctor`/`repair`：见 [BOOTSTRAP.md](BOOTSTRAP.md)。
- `/mqdh` 工作台在 DSH 同一 loopback listener 上注册（`ctx.webServer.register`）。
- 应用不携带 Marqdo CLI/Bundle/扩展/Tool 实现；它们从可信 Gitea 发布安装到 `MQDH_HOME`，安装布局与平台矩阵见 [DISTRIBUTION.md](DISTRIBUTION.md)。

## 能力地图（权威文档）

| 能力 | 权威文档 | 实现位置 |
| --- | --- | --- |
| 产品边界/数据布局/执行安全 | [ARCHITECTURE.md](ARCHITECTURE.md) | `packages/marqdo/harness/src/core/` |
| 生态目录、浏览与安装边界 | [ECOSYSTEM.md](ECOSYSTEM.md) | `src/ecosystem/`、`src/market/`、`src/tools/` |
| 官方知识插件与提示词边界 | [WIKI.md](WIKI.md) | `packages/marqdo/bundle/`、`scripts/mqdh.mjs` |
| 阅读桥（复用 View 合同） | [READER.md](READER.md) | `src/reader/` |
| 默认网络出口/代理/离线/审计 | [NETWORK.md](NETWORK.md) | `src/network/` |
| 首次启动、离线与失败处理 | [BOOTSTRAP.md](BOOTSTRAP.md) | `src/bootstrap/` |
| 本地脱敏报告与显式 Issue 提交 | [DIAGNOSTICS.md](DIAGNOSTICS.md) | `src/diagnostics/` |
| 桌面壳、安装器与三平台状态 | [TAURI.md](TAURI.md) | `src-tauri/`、`scripts/tauri/` |
| CI/CD 与发布回传 | [CI.md](CI.md)、[ci/](ci/) | `.github/workflows/mqdh-{linux,windows,macos}-release.yml`、`scripts/release.ts` |
| 平台矩阵、安装布局、更新/回退 | [DISTRIBUTION.md](DISTRIBUTION.md) | `src/distribution/`、`src/release/` |
| 构建、签名、发布与发布后验证 | [RELEASING.md](RELEASING.md) | `scripts/release-manifest.ts`、`scripts/release.ts` |
| 上游远端、同步与许可 | [UPSTREAM.md](UPSTREAM.md) | `scripts/upstream.sh` |
| 唯一现状与门禁矩阵 | [STATUS.md](STATUS.md) | 本仓证据（`docs/mqdh/evidence/`） |

## 任务导航

| 任务 | 必读 | 实现位置 | 验证 |
| --- | --- | --- | --- |
| 本地启动产品 | 本文、[ARCHITECTURE.md](ARCHITECTURE.md) | `scripts/mqdh.mjs` | `pnpm install && pnpm run build`；`node scripts/mqdh.mjs --version` |
| 首次启动/Bootstrap | [BOOTSTRAP.md](BOOTSTRAP.md) | `src/bootstrap/`、`src/cli/` | `node scripts/mqdh.mjs bootstrap --json`、`doctor --json`、`repair --json` |
| Web `/mqdh` 工作台 | [ARCHITECTURE.md](ARCHITECTURE.md) | `src/web/` | `pnpm run build` 后打开 `/mqdh`；状态见 [STATUS.md](STATUS.md) S06 |
| 文稿执行与审批 | [ARCHITECTURE.md](ARCHITECTURE.md)、[STATUS.md](STATUS.md) P 组 | `src/execution/` | `scripts/ci.sh` 的下游测试；真实浏览器审批见 STATUS |
| 阅读桥 | [READER.md](READER.md) | `src/reader/` | `scripts/ci.sh`；View 导出合同回归按 STATUS P09 |
| 私人知识 | [ARCHITECTURE.md](ARCHITECTURE.md) | `src/knowledge/` | `scripts/ci.sh`；状态见 [STATUS.md](STATUS.md) K 组 |
| 生态目录/安装 | [ECOSYSTEM.md](ECOSYSTEM.md)、[MARKET.md](MARKET.md) | `src/ecosystem/`、`src/market/`、`src/tools/` | `node scripts/mqdh.mjs bootstrap --json`；`scripts/ci.sh` |
| 诊断与反馈 | [DIAGNOSTICS.md](DIAGNOSTICS.md) | `src/diagnostics/` | `node scripts/mqdh.mjs report list`；`report submit --confirm` 需显式同意 |
| 发行与更新 | [DISTRIBUTION.md](DISTRIBUTION.md)、[RELEASING.md](RELEASING.md) | `src/distribution/`、`src/release/` | `node scripts/mqdh.mjs update check --json`；tag 上 `bash scripts/package.sh` |
| 上游同步 | [UPSTREAM.md](UPSTREAM.md)、[upstream-delta.md](upstream-delta.md) | `scripts/upstream.sh` | `bash scripts/upstream.sh report`；`candidate <sha>` 仅在真实同步时使用 |

## 关键不变量（安全）

- 凭证只存 `MQDH_HOME/config/credentials.json`（0600）；不得写入仓库、日志、诊断报告或模型上下文。诊断/反馈不含凭据、私有知识正文、用户文件或完整会话。
- 唯一默认网络出口：所有自有出站按 [NETWORK.md](NETWORK.md) 经受控代理/镜像/离线策略；运行时模块不得各自 `fetch`。
- 审批一次一授权：文稿执行与生态变更通过 `ctx.approval.request`，模型不能提供 URL/argv/安装根。
- 应用不复制 Marqdo 生产源码；运行时/Bundle/Tool 来自可信发布安装。
- `MQDH_HOME` 与安装树分离；更新只影响新任务，回退目标受保护。
- 对上游文件的修改必须记录在 [upstream-delta.md](upstream-delta.md)，并优先使用公开 seam。
- 不建第二套产品规范、包管理、反馈后端或渲染器：正文只在权威文档维护，本文只导航。

## 真实验收入口

```sh
pnpm install --frozen-lockfile
pnpm run build
MQDH_TEST_INSTALL=1 MARQDO_CI_OUT=.ci bash scripts/ci.sh
node scripts/mqdh.mjs --version
node scripts/mqdh.mjs doctor --json
bash scripts/package.sh          # tag/发行构建时；含冷安装与 package-evidence.json
```

- 仓库 CI：`.github/workflows/mqdh-{linux,windows,macos}-release.yml`（GitHub Actions 第二远程，逐字节镜像同一 Gitea 提交；Gitea 仍是源码/发行权威）。
- 状态与证据：唯一现状是 [STATUS.md](STATUS.md)，逐项命令/SHA/摘要见 [evidence/](evidence/)。本入口不复制矩阵、不把 UNVERIFIED 写成 PASS。

## 阅读顺序

本入口 → [STATUS.md](STATUS.md)（现状）→ [ARCHITECTURE.md](ARCHITECTURE.md)（边界）→ 对应能力的权威文档 → `packages/marqdo/harness/src/` 实现 → 对应测试/`docs/mqdh/evidence/`。新增文档只加入 [README.md](README.md) 的列表，不在此复制正文。
