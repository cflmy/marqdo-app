# 应用发行、安装与更新

> **2026-12-03 更新（#31）**：桌面安装形态改为 **Tauri 2**，主产物为 Linux `.deb`、
> Windows NSIS `.exe`、macOS `.dmg`；portable `.tar.gz` 保留为高级/诊断资产。
> 桌面壳、生命周期、安全与三平台状态以 [TAURI.md](TAURI.md) 为唯一现行规范；
> 本文的发行清单、更新与数据边界继续有效。

MQDH 是**默认对外发行**的单用户应用：用户下载安装包，在自己的电脑上安装，不依赖 Rust、Node、pnpm 或源码 checkout。应用安装与 `MQDH_HOME`（会话、私人知识、运行证据、Marqdo 运行时）严格分离。

## 1. 平台矩阵

| 平台 | 主安装产物 | 高级/诊断资产 | 状态 |
| --- | --- | --- | --- |
| Linux x86_64 glibc ≥ 2.39 | `.deb`（Tauri，内置 Node 运行时，用户级安装） | `marqdo-harness-<v>-x86_64-unknown-linux-gnu.tar.gz` | 可构建；真实安装验收按发行记录 |
| Linux aarch64 | 未发布 | — | `UNVERIFIED`；不生成同名制品 |
| Windows x64 | NSIS `-setup.exe`（Tauri，currentUser） | 不再以 portable ZIP 作为官方路径 | **BLOCKED**：无原生 Windows agent |
| macOS arm64 | `.dmg`（Tauri） | — | **BLOCKED**：无原生 macOS agent 与签名/公证凭据 |

`detectPlatform` 对未发布目标返回 `supported=false` 与具体原因；更新检查在下载前按 manifest 的 target/min_glibc/Node/CLI 兼容范围拒绝。应用不继承 DSH 桌面或官方发布声明。三平台主产物、安装器验收与安全边界见 [TAURI.md](TAURI.md)。

当前公共 Beta 发行身份（唯一来源是 Gitea Release）：

| 项 | 值 |
| --- | --- |
| tag / 源提交 | `mqdh-v0.1.0-beta.1` → `0f63ced004be9a9de69f897c3385558dfd753287` |
| Release | <https://github.com/cflmy/marqdo-app/releases> |
| 归档 | `marqdo-harness-0.1.0-beta.1-x86_64-unknown-linux-gnu.tar.gz`，786,741,787 B，sha256 `68cbb8f8…cd7d` |
| 运行时 | 根已接受 `marqdo-cli v3.0.0-rc.7`（`63562d8…`）+ Bundle 0.3.0，由 `mqdh bootstrap` 安装 |
| 根接受记录 | 主仓库 `docs/release-acceptance/mqdh-linux-x86_64-0.1.0-beta.1.json` |

## 2. 安装布局

```text
MQDH_INSTALL_ROOT/                 # 默认 ~/.local/opt/mqdh
├── versions/<version>-<sha12>/    # 不可变应用树（scripts、apps、packages；不含 Node）
├── node/node-<version>-<target>-<sha12>/  # 可跨应用版本复用的 Node 层
├── staging/                       # 更新候选（未激活）
├── current.json                   # 应用 + Node 组合指针（version/install_id/node/previous/previous_node/plan_id）
└── bin/mqdh                       # 生成的用户级启动器（读 current.json）

~/.local/bin/mqdh                  # 可选符号链接
MQDH_HOME/                         # 用户数据，卸载默认保留
```

`install.sh` 支持 `--prefix`、`--no-path`、`--uninstall`；卸载只删除安装树与指向它的 wrapper，保留 `MQDH_HOME`。安装/卸载不需要 root，不写系统目录，不修改全局 PATH。

`mqdh` wrapper 优先使用安装树内的 `runtime/node`，否则要求系统 Node ≥ 24；应用包因此不要求用户预装 Node。`SOURCE_SHA` 与 `packages/marqdo/harness/package.json` 固定应用身份。

### Windows x86_64 portable（历史实验，非官方安装路径）

```text
%LOCALAPPDATA%\MQDH\               # 默认安装前缀（-Prefix 可改）
├── versions/<version>-<sha12>/    # 不可变应用树（含 runtime\node.exe、scripts、apps、packages）
├── current.json                   # 原子活动版本指针
└── bin\mqdh.cmd                   # 生成的用户级启动器（读 current.json）

%APPDATA%\Microsoft\Windows\Start Menu\Programs\MQDH.lnk   # 可选快捷方式
MQDH_HOME\                          # 用户数据，默认 %USERPROFILE%\.local\share\marqdo-harness
```

`install.ps1` 支持 `-Prefix`、`-NoPath`、`-NoShortcut`、`-Uninstall`。它把已解压树移入 `versions/`（同一卷内是移动，不复制整套依赖），写入 `current.json`，生成读指针的 `bin\mqdh.cmd`，可选加入用户 PATH 与开始菜单快捷方式；卸载只删除安装树与指向它的启动器，保留 `MQDH_HOME`。解压后的目录也可直接用根目录 `mqdh.cmd` 运行（便携模式）。Windows 产物当前未签名，应用内自动更新未验证；Windows 用户按发布说明手动下载安装新版本。

Windows 实验包内置离线运行时目录 `runtime-deps/`：一个 `marqdo-3.0.0-rc.7-x86_64-pc-windows-msvc.tar.gz` 及其 `.sha256`，内含 CLI、Provider Worker 与 `marqdo-stdlib 0.3.0` Bundle。`scripts/mqdh.mjs` 在未显式设置 `MQDH_BOOTSTRAP_OFFLINE` 时把 bootstrap 指向该目录，因此首次启动可在无网络时完成运行时安装与校验；`mqdh bootstrap --offline <dir>` 可覆盖。该离线包只提供运行时，默认 Knowledge/View Tool 在没有 Windows 归档时以 `bootstrap.offline_tool_missing` 显式跳过，不伪造安装。运行时归档、Bundle 摘要、平台 target 与二进制摘要由 `RELEASE_INFO.json` 声明并在安装前校验。

### Windows x86_64 便携 ZIP（正式分发形态）

正式 Windows 用户路径是**单一下载的 ZIP 便携包**，不再要求终端、`install.ps1` 或分卷脚本：

```text
MQDH-<version>-win-x64.zip
└── MQDH-<version>-win-x64/
    ├── MQDH.exe              # 双击启动：离线 bootstrap 后打开工作台；无控制台窗口
    ├── README-Windows.txt
    ├── runtime/node.exe
    ├── runtime-deps/         # CLI/Worker/Bundle 离线运行时（摘要校验）
    └── ...（继承的 DSH Web UI 与 MQDH 应用代码）
```

- 解压后双击 `MQDH.exe` 即可；首次启动自动安装内置运行时，然后打开继承的 DSH Web UI（当前仅少量品牌化，见 `marqdo-app-harness#25`）。后台服务用 `MQDH.exe --stop` 退出。
- 用户数据默认 `%LOCALAPPDATA%\MQDH\data`，可由 `MQDH_HOME` 覆盖；删除解压目录不影响用户数据。
- 该 ZIP 由 `scripts/package-windows-zip.ps1` 从已验证的 Windows 应用树生成，并做冷解压 + 启动 + 工作台 HTTP + 运行时安装检查。
- EXE 安装器、签名、桌面/开始菜单集成仍属于 #25 的后续阶段；当前 ZIP 是正式便携形态，不是“过渡分卷脚本”。

## 3. 发行合同

`mqdh-release.json`（一个平台一个文件）由 `scripts/release-manifest.ts` 生成：

```json
{
  "schema": "marqdo.mqdh.release",
  "schema_version": 1,
  "app": { "name": "marqdo-harness", "command": "mqdh", "version": "0.1.0",
           "source_sha": "<40hex>", "dsh_upstream_sha": "<40hex>", "node": "v24.22.3" },
  "platform": { "target": "x86_64-unknown-linux-gnu", "os": "linux", "arch": "x64",
                "min_glibc": "2.39", "minimum_os": null },
  "channel": "stable",
  "asset": { "name": "mqdh-app-0.1.0-x86_64-unknown-linux-gnu-<64hex>.tar.gz",
             "size": 27704088, "sha256": "<64hex>", "target": "x86_64-unknown-linux-gnu" },
  "node_artifact": { "role": "node", "version": "24.22.3",
                     "name": "mqdh-node-24.22.3-x86_64-unknown-linux-gnu-<64hex>.tar.gz",
                     "size": 30050736, "sha256": "<64hex>", "target": "x86_64-unknown-linux-gnu" },
  "compatibility": { "cli": ">=3.0.0-rc.6 <4.0.0", "bundle": ">=0.1.0",
                     "protocols": { "analysis": 3, "observation": 1 }, "node": ">=24.22.3" },
  "known_limits": [],
  "published_at": "…",
  "signature": { "algorithm": "ed25519", "key_id": "ed25519:…", "value": "<base64>" }
}
```

`asset` 是**应用层**（不含 Node）；`node_artifact` 是其验证过的 Node 层。宿主安装器是同一 Release 的独立角色，摘要记录在 `release-evidence.json.installers`，不由应用清单伪装为应用资产。同一 Release 可以只有一个角色，未出现的角色不得虚构。

- tag：`mqdh-v<version>`；资产命名：`marqdo-harness-<version>-<target>.tar.gz`，禁止同名覆盖。
- 同 Release 至少包含：归档、`.sha256`、`mqdh-release.json`、`release-evidence.json`；有签名时附 `mqdh-release.json.sig`。
- 签名：Ed25519，签名覆盖“去掉 `signature` 字段后的 canonical JSON”。公钥通过 `MQDH_RELEASE_PUBLIC_KEY` 配置；没有公钥时 `unsigned` 明确披露，不伪造。发布流水线只有提供 `MQDH_RELEASE_PRIVATE_KEY`/`MQDH_RELEASE_PUBLIC_KEY` 才生成签名。
- `channel`：版本含 prerelease 后缀即 `beta`，否则 `stable`；应用更新不跨通道自动切换。
- 应用发布名、包名、发行地址与 DeepSeek 官方 DSH 完全分离。

## 3.1 分层运行时下载、镜像就绪与诊断（#57）

安装器内嵌 `src-tauri/runtime-dependency.json`（`schemaVersion: 2`），声明应用层与 Node 运行时层的 `tag`、`target`、GitHub 原始 URL、可信镜像列表、精确字节数与 SHA-256。可信源只有官方 GitHub Releases、官方 S3 国内镜像与官方 Gitee Releases（同一 tag 下同字节附件，单附件超过 Gitee 100 MiB 上限时该层不生成 Gitee 候选）。候选路径必须指向同一个 `<tag>/<basename>`；新描述符还会交叉校验层角色前缀、target 与摘要命名。运行时只按这份描述符下载，全部候选共用同一摘要与字节数，摘要或长度不符即 fail-closed，不激活坏包。

构建脚本 `scripts/tauri/runtime-dependency.mjs` 在写入描述符前先由 `scripts/tauri/runtime-mirror-contract.mjs` 校验描述符与产物清单一致，并输出 `MARQDO_CI_OUT/runtime-mirrors-<target>.json`。该清单是发布与镜像的交接输入：逐层列出不可变 basename、字节数、SHA-256 与 GitHub/S3/Gitee 候选 URL，发布和镜像流程不需要另建命名规则。

发布完成后必须对描述符指向的实际资产做匿名回读，再记录镜像就绪：

```sh
node scripts/tauri/verify-runtime-mirrors.mjs \
  --inventory .ci/runtime-mirrors-<target>.json \
  --release-json <GitHub Release API 响应>.json \
  --out .ci/runtime-mirror-readiness-<target>.json
```

门禁逐源执行匿名完整 HTTPS GET 并按清单校验字节数与 SHA-256，同时用 Release API 的大小与 `digest` 校验已发布资产。`http-404`、`timeout`、`size-mismatch`、`digest-mismatch` 分别记录；只有每个应存在来源都回读通过、且 Release 资产与构建清单一致时 `status` 才为 `ready`。镜像缺失时以 `--allow-missing` 写出 `not-ready` 报告；按同一字节幂等补发后重跑即可，无需清理用户数据。GitHub 独立发行、国内镜像就绪与根接受/推荐是三个独立事实，不得互相推导。

启动下载失败时，`MQDH_HOME/logs/mqdh-desktop.log` 按“层角色、发行 tag、target、资源文件名、候选来源、HTTP 状态与失败类型”记录逐源结果；启动错误汇总各源类型（如 `github: timeout, s3: http-404`），并在写日志前脱敏 token、签名重定向参数与本机路径。失败不会激活未校验的包，上一可用组合与 `MQDH_HOME` 用户数据保留，可在「首次启动」页重试。

## 4. 更新

```sh
mqdh update check [--json] [--channel stable|beta] [--force]
mqdh update plan  [--json] [--channel stable|beta] [--version <v>]
mqdh update install --confirm [--plan <plan_id>] [--version <v>] [--json]
mqdh update rollback --confirm [--json]
```

流程：检查（默认 30 分钟缓存，`--force` 立即）→ 版本/平台/glibc/Node/CLI 兼容判断 → 生成计划（基线、应用资产、Node 层、磁盘、步骤与摘要）→ 用户确认计划摘要 → 下载应用到 `staging` → SHA-256/大小/平台校验 → 安装或复用 `node/` 层 → 解包并校验 `SOURCE_SHA`、产品版本、`scripts/mqdh.mjs`、`apps/cli/lib/bin.js` → 用该 Node 层运行候选 `--version` smoke（临时 home）→ 原子写 `current.json` → 保留上一应用 + Node 组合供回退。计划生成后基线或目标变化时，旧授权失效并返回 `update.plan_changed`。

- 运行中的进程继续使用已加载的版本；**下一次启动**由 wrapper 读取新指针。活跃任务不因更新切换环境。
- 失败关闭：摘要/平台/兼容/smoke 任一失败都不改指针，staging 清理。
- 更新不触碰 `MQDH_HOME/ecosystem`；Marqdo 运行时仍由 Bootstrap/生态中心独立管理。
- 发行仓库必须启用 Gitea Releases（`has_releases=true`）且公开；否则匿名检查返回 403/404，状态显示 `update.unavailable`（不是伪造“已是最新”）。当前 `cflmy/marqdo-app-harness` 已公开并启用 Releases。
- `update check` 同时展示最新候选的 `published_at`、官方下载 URL（`latest.asset.url`）、Release 页面 URL（`latest.release_url`）、`known_limits` 与发布说明；发布说明来自可信 Gitea Release body（截断到 8 KiB），不是第二份清单。JSON 字段为 `latest.notes` 与 `latest.release_url`。
- `mqdh status [--json]` 只读展示已持久化的更新视图（channel、上次检查时间、是否可更新、最新候选、最后一个错误），不触发网络检查；JSON 字段为 `update`。需要最新检查时显式运行 `mqdh update check`。

## 5. 构建与发布

```sh
pnpm install --frozen-lockfile
pnpm run build                       # 10/10 gates
bash scripts/tauri/build-app-only.sh # app 层 + Node 层 + 签名清单，无 Rust/Tauri
```

宿主原生能力、安全边界或系统集成真实变化时才运行完整安装器构建：

```sh
bash scripts/tauri/build-linux.sh    # deb + 安装器证据 + 同层 app/Node 资产
# .ci/: deb、归档、.sha256、mqdh-release.json（含 installers）、release-evidence.json、package-evidence.json
MQDH_GITEA_TOKEN=... node scripts/release.ts --version 0.2.0-beta.1 \
  --source "$(git rev-parse HEAD)" --assets .ci            # dry-run
MQDH_GITEA_TOKEN=... node scripts/release.ts ... --publish  # 不可变发布
```

Windows x86_64 实验性构建（在真实 Windows + Node ≥ 24.22.3 上执行；产物未签名、尚无原生 CI lane）：

```powershell
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
$env:MQDH_NODE24_DIR = 'C:\path\to\node24'   # 含 node.exe 与 pnpm.cmd
powershell -ExecutionPolicy Bypass -File .\scripts\package-windows.ps1
# .ci\: marqdo-harness-<version>-x86_64-pc-windows-msvc.tar.gz (+.sha256)
#       mqdh-release.json、release-evidence.json、package-evidence.json
```

`package-windows.ps1` 在生产依赖树上使用 `--prod --node-linker=hoisted`，避免 pnpm 链接农场让归档依赖符号链接权限；随后从归档冷解压、运行 `install.ps1`、`mqdh --version`、`mqdh doctor --json` 与 `mqdh --dump-config` 并把结果写入 `package-evidence.json`。

`package.sh` 会从**归档**做一次冷安装：解包到干净目录、`install.sh --prefix`、`mqdh --version`、`mqdh doctor --json`、`mqdh --dump-config`，并把版本/schema/结果写入 `package-evidence.json`。生产发布顺序：同 SHA CI 通过 → 构建 → 冷安装 → 生成/签名 manifest → 上传权威 Gitea Release → 保存证据。生产签名、macOS/Windows、第二台干净主机、真实回滚演练仍未验证，见 [STATUS.md](STATUS.md)。

## 6. 边界与非目标

- 不做应用商店、静默自动升级、遥测、账号或多租户。
- 不把 Marqdo CLI/stdlib/ext/tool 源码或二进制打进应用安装包。
- 不新建第二套包管理器/锁/发行索引；复用 Gitea Release 与 `mqdh-release.json`。
- 未验证平台不得出现在发行清单；不伪造签名/公证。
