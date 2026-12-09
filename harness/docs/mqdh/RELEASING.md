# 发布流程

发布工具：`scripts/tauri/build-linux.sh`（Tauri deb + portable 归档 + 冷 smoke）、`scripts/package.sh`（portable 构建 + 冷安装验证）、`scripts/release-manifest.ts`（清单/签名/证据）、`scripts/tauri/attach-installers.mjs`（安装器摘要）、`scripts/release.ts`（Gitea 发布，默认 dry-run）。凭据只来自环境，不写入仓库、日志或制品。桌面安装合同见 [TAURI.md](TAURI.md)。

## 1. 发布前

1. 责任提交已在 `main`，`docs/mqdh/STATUS.md` 与证据已更新；仓库必须已启用 Gitea Releases（`has_releases=true`）并公开。
2. 同 SHA 的应用 CI 通过：GitHub Actions 三平台工作流（[CI.md](CI.md)：`mqdh-linux-release.yml`、`mqdh-windows-release.yml`、`mqdh-macos-release.yml`）在 `ci-source` 镜像的同一 Gitea 提交上 success；`release-evidence.json.ci` 与资产摘要必须来自该 run。`scripts/ci.sh` 仍用于本地/组件门禁，不再作为应用发行 CI 来源。
3. 版本在 `packages/marqdo/harness/package.json` 唯一维护；tag 必须是 `mqdh-v<version>`，预发布后缀决定 `prerelease`。
4. 记录实际测试运行时：打包时设置 `MQDH_CLI_SOURCE_SHA=<40 hex>`，该值进入 `release-evidence.json.dependencies`，供根 reconcile 校验与根 gitlink 一致。
5. 准备 Node 24 / pnpm 11 构建环境与 ≥ 12 GiB 临时空间（归档 + 解包 + 冷安装）。

## 2. 构建

官方发布路径是 GitHub Actions：把 Gitea 权威提交镜像到 `github:refs/heads/ci-source`，再以 `source_sha=<提交>`、`publish=true` 派发对应平台工作流（见 [CI.md](CI.md)）；各平台 `publish` 步骤把本平台最终字节与证据回传同一 Gitea Release。下面的本地命令只用于开发期复现、诊断或离线补证，不产生发行 CI 事实。

```sh
pnpm install --frozen-lockfile
DSH_CLIENT_TITLE="Marqdo Harness" pnpm run build
bash scripts/tauri/build-linux.sh
```

输出 `.ci/`：

| 文件 | 说明 |
| --- | --- |
| `mqdh-app-<version>-x86_64-unknown-linux-gnu-<sha>.tar.gz` | 应用层（不含 Node；更新器与桌面宿主消费） |
| `mqdh-node-<node>-x86_64-unknown-linux-gnu-<sha>.tar.gz` | 独立 Node 层（跨应用版本复用） |
| `…tar.gz.sha256` | 各层摘要 |
| `mqdh-release.json` | 发行清单（`asset` + `node_artifact`） |
| `mqdh-release.json.sig` | 可选 Ed25519 签名 |
| `release-evidence.json` | 构建身份、tag、签名状态、未验证项 |
| `package-evidence.json` | 冷安装实测结果 |

## 3. Windows x86_64 实验性构建

仅在真实 Windows + Node ≥ 24.22.3 上执行；产物**未签名**、尚无原生 Windows CI lane，因此按实验性分发，不进入 `mqdh-v<version>` 应用更新渠道：

```powershell
pnpm install --frozen-lockfile --ignore-scripts
$env:DSH_CLIENT_TITLE = "Marqdo Harness"
pnpm run build
$env:MQDH_NODE24_DIR = 'C:\path\to\node24'
powershell -ExecutionPolicy Bypass -File .\scripts\package-windows.ps1 -RuntimeDeps C:\path\to\runtime-deps
```

`-RuntimeDeps` 是一个受控离线运行时目录：其中 `marqdo-<version>-x86_64-pc-windows-msvc.tar.gz` 与 `.sha256` 必须来自组件仓的 Windows 运行时构建，包含 CLI、Provider Worker、`RELEASE_INFO.json`、`SOURCE_SHA` 与 Bundle；打包脚本会逐字节校验摘要并把该目录放进应用树的 `runtime-deps/`，由启动器在首次 bootstrap 时使用。

输出 `.ci/marqdo-harness-<version>-x86_64-pc-windows-msvc.tar.gz`、`.sha256`、`mqdh-release.json`、`release-evidence.json`、`package-evidence.json`。发布使用实验性 tag（例如 `mqdh-win-experimental-<date>`），不属于 `mqdh-v<version>` 更新渠道；不得用它替换 Linux 正式 tag 或声称 Windows 已 supported。升级路径：用户手动下载运行新 `install.ps1`；应用内 Windows 更新未验证。

## 4. 签名（可选但推荐）

```sh
MQDH_RELEASE_PRIVATE_KEY=/secure/mqdh-release.key \
MQDH_RELEASE_PUBLIC_KEY=/secure/mqdh-release.pub \
bash scripts/package.sh
```

- 私钥只用于构建环境；公钥进入安装/更新信任配置 `MQDH_RELEASE_PUBLIC_KEY`。
- 没有密钥时 manifest 明确为 unsigned；不得手工添加假签名。
- 轮换密钥必须同时提高版本并在证据中记录新旧 `key_id`。

## 4. 发布

```sh
MQDH_GITEA_TOKEN=... node scripts/release.ts --version 0.1.0 \
  --source "$(git rev-parse HEAD)" --assets .ci            # dry-run：校验本地资产
MQDH_GITEA_TOKEN=... node scripts/release.ts ... --publish  # 创建 tag/Release 并上传
```

脚本会：校验 manifest/source/版本/摘要/证据一致 → 确认 tag 尚不存在（发行不可变）→ 创建 Release（prerelease 依据版本后缀）→ 逐项上传资产。任何一步失败都不能重命名/覆盖已发布资产；修正后提升版本重新发布。

发布完成后由根仓 `scripts/reconcile-releases.py` 按应用发行契约独立核验（tag→完整 SHA、同 SHA CI、资产匿名逐字节回读、`dependencies` 与根 gitlink 一致）；根接受记录与公开发行投影是另一层事实，不由应用发布自动推导。

## 5. 发布后验证

在干净用户/干净主机（无 Node/Rust/pnpm/源码）执行：

```sh
tar -xzf marqdo-harness-<version>-x86_64-unknown-linux-gnu.tar.gz
cd marqdo-harness-<version>-x86_64-unknown-linux-gnu
./install.sh --prefix ~/.local/opt/mqdh
~/.local/opt/mqdh/bin/mqdh --version
~/.local/opt/mqdh/bin/mqdh doctor --json
~/.local/opt/mqdh/bin/mqdh bootstrap --json
~/.local/opt/mqdh/bin/mqdh --dump-config
```

再验证更新/回退：用上一个已发布版本安装 → `mqdh update check --channel beta --json`（应读到本次 Release 的版本、资产摘要、发布说明与官方 URL）→ `mqdh update install --confirm` → 新版本启动 → `mqdh update rollback --confirm` → 旧版本启动且 `MQDH_HOME/ecosystem` 不变。自动安装按现行政策保持关闭；证据记录应用 SHA、tag、平台、Node、命令、退出码、size/sha256、冷安装日志与已知限制。

## 6. 失败与回滚

- 构建/冷安装失败：不发布；删除 `.ci` 产物，修复后同版本重试。
- 上传中途失败：不覆盖同名资产；保留流水线产物，按 Gitea 返回的实际状态清理草稿后重试。
- 已发布版本有缺陷：发布更高版本；不删除或重写旧资产。用户侧可 `mqdh update rollback --confirm`。
- 签名错误：停止发布，轮换密钥并提升版本；不得重新上传同 tag。

## 7. 发布说明

创建 Gitea Release 时填写的 body 是产品内 `mqdh update check` 展示的发布说明唯一来源（截断到 8 KiB）；不要另建发布说明清单或第二份版本表。发布说明应包含用户可见变化、已知限制和升级注意项，且不得包含凭据、私有数据或未验证的 PASS 声明。

## 8. 未验证

生产签名证书/密钥托管、macOS 构建与公证、原生 Windows CI lane 与 Windows 应用内更新、第二台干净主机、低于 2.39 glibc 的平台、真实断网更新与弱网大文件下载。以上保持 `UNVERIFIED`，不得写成 PASS。
### Windows 便携 ZIP（正式分发）

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\package-windows-zip.ps1 `
  -AppArchive .ci\marqdo-harness-<version>-x86_64-pc-windows-msvc.tar.gz `
  -SourceSha <40hex> -OutDir .ci
```

脚本从已验证应用归档解出应用树，移除 `install.ps1`/`mqdh.cmd`，加入 `MQDH.exe` 启动器与 `README-Windows.txt`，生成 `MQDH-<version>-win-x64.zip` 与 `.sha256`；随后冷解压运行 `MQDH.exe`，确认工作台 HTTP 200 且离线运行时已安装。启动器为 Windows GUI 子系统（无控制台窗口），只负责启动运行时和打开继承的 DSH UI，不是第二套应用壳。前端品牌化范围见 `marqdo-app-harness#25`（继承 DSH，仅少量品牌化）。
