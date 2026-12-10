# MQDH 3.1.0-beta.8 发行证据（2026-12-10）

本文件记录 #64/#65 完成后的 Beta 发行事实。GitHub 是原始发行渠道；Gitee 与 S3 是镜像；npm 发布受凭据阻塞，单独记录。未完成的渠道不得写成 PASS。

## 发行身份

| 项 | 值 |
| --- | --- |
| 产品版本 | `3.1.0-beta.8` |
| GitHub tag / Release | `mqdh-v3.1.0-beta.8`（prerelease） |
| GitHub Actions run | [48350415661](https://github.com/cflmy/marqdo-app/actions/runs/48350415661)，`success` |
| 公共源码提交 | `97885e2319bcc9b565a83f3047ca84c7c1d62dc3` |
| 内部 harness 提交 | `33f26b3af7628fc44d5bfa545ade62575b38225a` |
| 内部 app 聚合提交 | `c227e9d` |
| 内部根组合提交 | `f469fdf9` |
| 清单 | [mqdh-release.json](https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.8/mqdh-release.json) |

清单关键字段：

- `asset`: `mqdh-app-3.1.0-beta.8-x86_64-unknown-linux-gnu-9a00c4ee…tar.gz`，42,196,769 B；
- `node_artifact`: `mqdh-node-24.22.3-x86_64-unknown-linux-gnu-66cd5680…tar.gz`，44,835,647 B；
- `compatibility.protocols`: `marqdo.analysis` / `marqdo.observation`；
- `installers`: Linux `.deb` 2,189,672 B，`unsigned`。

## 原生构建与发布

`MQDH release` run `48350415661` 的四个 job 全部 success：

| job | 结果 |
| --- | --- |
| validate | success |
| build (ubuntu-24.04) | success |
| build (windows-2022) | success |
| build (macos-15) | success |
| publish app-harness 3.1.0-beta.8 | success |

GitHub Release 实际资产（26 项）：Linux `.deb`、Windows NSIS `-setup.exe`、macOS `.dmg` 各含 `.sha256`；Linux/Windows `mqdh-app-*` 应用层与 `mqdh-node-*` Node 层；macOS 应用层与 Node 层为 `.tar.xz`；`mqdh-release.json`、`release-evidence.json`、`package-evidence.json`、平台安装器片段与 runtime budget 记录。

## 镜像与分发

| 渠道 | 状态 | 证据 |
| --- | --- | --- |
| GitHub | PASS | Release 已公开，tag `mqdh-v3.1.0-beta.8`，prerelease |
| S3 对象存储 | PASS | `mirror-s3.py`：26 个资产 `uploaded-verified`，匿名回读大小与 SHA-256 一致；前缀 `releases/mqdh/mqdh-v3.1.0-beta.8/` |
| Gitee | BLOCKED（可重试） | GitHub Actions `mirror` run `48360307985` 在写大资产时 `write operation timed out`；本地直传同样 SSL EOF。GitHub 原始 Release 与 S3 镜像不受影响；按政策单独重试，未完成前不宣称发行闭环 |
| npm `@cflmy/mqdh@3.1.0-beta.8` | BLOCKED | tarball 已生成并通过隔离冷装（`--version`/`status`/`doctor`/`--dump-config` PASS）；npm 凭据 `E401`/`E404`，无有效发布权限；旧 `3.1.0-beta.5` 仍是 registry 最新。已生成的 tarball sha256 `5cec55dc…` 可在取得权限后幂等发布 |
| 根对账/接受记录/官网指针 | UNVERIFIED | 本地 `reconcile-releases.py` 面向内部 Gitea 发行，不适用于本次 GitHub 公共 Release；未伪造根接受 |

npm tarball 事实：`cflmy-mqdh-3.1.0-beta.8.tgz`，17,877,370 B，sha256 `5cec55dc774402d57b4a1c9a6fb7f8a90f905629d200994b978c7a212d8231cc`，5,482 files，source `33f26b3a`。隔离 `npm install` 后 `mqdh 3.1.0-beta.8`、`status`、`doctor`、`--dump-config` 全部通过。

## 已知限制

- 安装器与 Git 清单均 `unsigned`；Ed25519 签名未配置，Beta 手动分发与自动可信更新仍按政策区分。
- Apple 公证/Developer ID、Windows 代码签名未配置。
- 真实模型对话、第二台干净主机、弱网/断网升级演练未在本次发行中运行。
- npm 发布与根接受/官网投影未完成，发行流程整体不得宣称完成。

## 复现命令

```sh
gh api repos/cflmy/marqdo-app/actions/runs/48350415661
curl -fsSL https://ghproxy.cflmy.top/https://github.com/cflmy/marqdo-app/releases/download/mqdh-v3.1.0-beta.8/mqdh-release.json
python3 scripts/public/mirror-s3.py --repo marqdo-app --tag mqdh-v3.1.0-beta.8 --github-proxy https://ghproxy.cflmy.top
```

## 根接受与官网投影（2026-12-10 补记）

- 根接受记录：`docs/release-acceptance/mqdh-linux-x86_64-3.1.0-beta.8.json`，根仓合并提交 `dab117a3`（PR #191）。
- 根数据 Release：`cflmy/marqdo` 的 `v3.1.0-beta.8`，含 `current.json`、不可变快照、接受记录与 reconcile report。
- 公开投影 revision：16，snapshot sha256 `37beff45ed6c930afb6655498f8fa840c6f0f46963a342a146bd8bf0c2a3d5f6`，root_source_sha `f469fdf9…`。
- 官网生产已部署并匿名回读：`https://marqdo.com/data/current.json` revision 16；下载中心显示 `mqdh-3.1.0-beta.8-linux-x86_64.deb`。
- npm 已由维护者发布：`@cflmy/mqdh` 的 `latest` 与 `beta` 均为 `3.1.0-beta.8`，integrity `sha512-+MwHwXnyCF0t5…`，与本地 tarball 一致。

按维护者决定，Gitee 大资产镜像受配额限制不作为本次发行阻塞项；S3 已提供 26 个资产的同字节镜像并匿名核验。发行闭环以 GitHub 原始 Release、S3 镜像、根接受记录和官网 revision 16 为准。

## 官网三平台投影补记（revision 17）

Windows 与 macOS 安装包在 GitHub Release 中已由同一 run `48350415661` 构建并发布，但首次官网投影只接受了 Linux。补记操作**未升级产品版本**，只在同一 `mqdh-v3.1.0-beta.8` 数据 Release 上更新公开投影：

- 新增根接受记录 `mqdh-windows-x86_64-3.1.0-beta.8.json`、`mqdh-macos-aarch64-3.1.0-beta.8.json`（根仓 PR #192）。
- 公开数据 revision 17，snapshot `28b19c4bf941862934c0c2f49bfffd263a036500b7094dd69d2f89cbaa037ab3`；同一 `cflmy/marqdo` Release `v3.1.0-beta.8` 追加新快照并更新 `current.json`。
- 官网 `https://marqdo.com/data/current.json` 已回读 revision 17；下载中心同时显示：
  - `mqdh-3.1.0-beta.8-linux-x86_64.deb`
  - `mqdh-3.1.0-beta.8-windows-x86_64-setup.exe`
  - `mqdh-3.1.0-beta.8-macos-aarch64.dmg`
- 未创建任何新版本 tag；误建的 `v3.1.0-beta.9` 数据 Release 已删除。

平台安装包身份来自 `release-evidence.json` 的安装器片段：Windows `db4ca438…`（1,416,550 B，NSIS）、macOS `3674727…`（1,934,021 B，DMG），均为 unsigned；S3 镜像包含同一字节。
