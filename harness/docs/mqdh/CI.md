# MQDH CI/CD 合同（GitHub Actions 第二远程）

> 2026-12-03 起生效。本文是 MQDH 应用 CI/CD 的唯一现行规范，依据 [marqdo-app-harness#33](https://github.com/cflmy/marqdo-app/issues)。它取代此前自部署 Woodpecker 的 MQDH 应用 CI/CD 运行；Woodpecker 仍可服务其它生态/组件与根对账，但**不再构建本应用**。

## 1. 权威与远程

| 事实 | 唯一权威 | 说明 |
| --- | --- | --- |
| 源码提交 | Gitea `cflmy/marqdo-app-harness`（`origin`） | GitHub 不得成为源码权威 |
| 工单 / PR / 评审 | Gitea | 不在 GitHub 建第二套工作入口 |
| 版本 / tag / Release / 资产 | Gitea | GitHub 不发布产品 Release |
| CI/CD 运行 | GitHub Actions（第二远程 `github`） | 在同一提交 SHA 上构建；结果回传 Gitea |

本地仓库保留两个远程：`origin` = Gitea，`github` = `https://ghproxy.cflmy.top/https://github.com/cflmy/marqdo-app-harness.git`（维护者本机经批准代理；GitHub Actions runner 本身直连 GitHub，不依赖该代理）。

同步方向只有 **Gitea → GitHub**，由维护者在受保护流程中执行：

```sh
git push github <gitea-main-sha>:refs/heads/ci-source --force-with-lease
git push github <gitea-main-sha>:refs/tags/mqdh-v<version>
```

`ci-source` 是**逐字节同一 SHA** 的镜像分支（不是压缩包重建的合成提交），因此 `git rev-parse HEAD` 与 Gitea 提交 SHA 完全一致。GitHub 镜像不得产生独立源码提交；发布 SHA 必须与 Gitea tag/提交一致。

GitHub 默认分支 `main` 只保存三个 `mqdh-*-release.yml` 工作流文件作为 `workflow_dispatch` 的注册入口（Actions 要求工作流存在于默认分支），不是源码分支；不要在 `main` 上放源码或产生版本事实。

## 2. 工作流

三个独立的应用发布工作流（按平台拆开，单个平台失败不阻塞其它平台）：

| 工作流 | job runner | 触发 | 产物 |
| --- | --- | --- | --- |
| `mqdh-linux-release.yml` | `ubuntu-24.04` | `workflow_dispatch` | portable `.tar.gz` + Linux `.deb` + `mqdh-release.json`/`release-evidence.json` + `mqdh-installer-linux.json` |
| `mqdh-windows-release.yml` | `windows-2022` | `workflow_dispatch` | NSIS `-setup.exe` + `mqdh-installer-windows.json` + `release-evidence-windows.json` |
| `mqdh-macos-release.yml` | `macos-latest`（Apple Silicon） | `workflow_dispatch` | `.dmg`（无 Developer ID 时明确 unsigned）+ `mqdh-installer-macos.json` + `release-evidence-macos.json` |

触发只接受 `ref = ci-source` 的 `workflow_dispatch`，输入 `source_sha`（= Gitea 权威提交，40 hex）、`version`、`publish`；Linux 另有 `cli_source_sha`（记录本次构建声明的已接受 `marqdo-cli` 运行时依赖）。工作流第一步校验 `git rev-parse HEAD == source_sha`，否则整个 job 失败。

`mqdh-release.json` / `release-evidence.json` 继续是唯一发行清单/证据；`release-evidence.json` 追加 `ci = { provider: "github-actions", workflow, run_id, run_url, head_sha }`，`head_sha` 等于权威源 SHA（不是 CI 分支上的其它提交）。

每平台 `publish=true` 时由受保护 secret `GITEA_TOKEN` / `GITEA_USERNAME` 把本平台最终字节追加到同一 `mqdh-v<version>` Gitea Release；发布 job 与普通构建 job 权限分离，fork PR 不注入发布凭据。发布后必须匿名回读 Gitea Release 资产；回读失败不得进入根接受/官网推荐。

## 3. 安全

- GitHub token 只保存在本地受控文件；Gitea 发布 token 只作为 GitHub Actions secret `GITEA_TOKEN`，不进入仓库、日志、Issue、构建产物。
- Actions 固定到不可变 commit SHA，依赖用锁文件；不使用浮动 latest。
- 保护 tag `mqdh-v*` 与 publish 输入；fork PR 不接触 secret。
- 现有“只提醒、不自动下载/安装/重启”的更新策略不变。

## 4. 明确不做

- 不更换 `origin`，不把 GitHub 设为源码/工单/Release 权威。
- 不保留应用双 CI；Woodpecker 配置只作为 `ci/woodpecker/` 历史模板。
- 不用 Wine、交叉编译或模拟窗口冒充 Windows/macOS 原生 `supported`。
- 不新增第二套版本表、manifest 或发布协议。

## 5. 历史

- 2026-12-03 之前：自部署 Woodpecker（单 Linux agent，无原生 Windows/macOS agent，Rust/crates.io 构建不稳定）→ 已停止作为应用 CI/CD。
- 2026-12-03 至 12-04：先以 Gitea archive 下载、后以分批合成 `ci-source` 树尝试构建；合成提交与权威 SHA 不一致，已弃用并改为逐字节镜像分支。
- 迁移记录与验收矩阵见 Gitea #33。
