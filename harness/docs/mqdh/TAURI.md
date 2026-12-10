# MQDH 桌面壳（Tauri 2）现行合同

> 状态：2026-12-03 起生效。本文是 MQDH 桌面封装与安装包的**唯一现行规范**，
> 依据 [marqdo-app-harness#31](https://github.com/cflmy/marqdo-app/issues)。
> 它取代此前“恢复 Electron 独立桌面发行”的路线；此前发布的 portable 归档与
> Windows 实验发行保留为历史事实，不再是官方桌面安装路径。

## 1. 一个工作台、一个产品

```
系统安装器 (deb / NSIS / DMG)
  └─ Tauri 2 壳（仅窗口、启动、退出、受限导航）
       └─ 既有 /mqdh 工作台（同一 React/Web UI，不复制页面）
            └─ 受控 loopback Harness 服务（既有 Node 后端，不重写业务）
                 └─ 独立发行的 CLI / Worker / Bundle / Tool / Ext
```

- 工作台、路由、业务状态、主题、生态中心继续由现有 `/mqdh` 实现。
- Tauri 壳不实现业务 API、不实现第二套更新器、不做第二个前端。
- Marqdo 运行时仍由 Bootstrap/生态中心按既有发行合同独立安装和升级。
- 浏览器入口与桌面入口共用同一工作台；浏览器入口保留为开发、自部署和诊断路径。

## 2. 源码位置与唯一版本

| 路径 | 责任 |
| --- | --- |
| `src-tauri/` | Tauri 壳：窗口、后端进程生命周期、受限导航、单实例、日志 |
| `src-tauri/tauri.conf.json` | 产品名、bundle identifier、权限、各平台安装器配置 |
| `src-tauri/capabilities/` | 最小 capability（只启用 `core:default`，无 shell/fs/http/process 权限） |
| `scripts/tauri/` | 资源准备、Linux/Windows/macOS 构建、安装器证据附加 |
| `.github/workflows/mqdh-{linux,windows,macos}-release.yml` | GitHub Actions 三平台构建与 Gitea 发布（现行，见 [CI.md](CI.md)） |
| `docs/mqdh/ci/woodpecker/` | 迁移前 Woodpecker 配置（历史，不再运行） |

产品版本只存在于 `packages/marqdo/harness/package.json`。构建脚本读取该值并通过
`tauri build --config '{"version":"..."}'` 传给打包器；壳的 `--version` 由
`build.rs` 从同一文件嵌入。**不得**在 `tauri.conf.json` 手工维护第二份版本。

## 3. 后端生命周期

```text
桌面启动 → 读取 MQDH_HOME → 复用或安装经校验的应用依赖
         → 首次准备独立发行的 Marqdo 运行时
         → 以子进程启动 scripts/mqdh.mjs --host 127.0.0.1 --port 0 --no-open
         → 读取既有服务打印的就绪 URL（含一次性 token）
         → 窗口进入本机服务后，在同源页面完成登录
退出     → 向本实例拥有的进程组发送 SIGTERM（Windows 用 taskkill /T）
         → 超时后 SIGKILL；不触碰用户独立运行的服务或其它实例
```

- 只绑定 loopback，端口由 OS 分配；就绪不是“端口可连接”，而是既有服务自己打印的
  带 token URL 出现。
- 就绪超时 120 秒；失败显示可恢复提示并写入 `MQDH_HOME/logs/mqdh-desktop.log`
  （token 在写日志前脱敏）。
- 首次启动按安装器固定的 URL、字节数和 SHA-256 下载应用依赖，所有耗时阶段遵循下文「长任务进度规范」持续展示进度与阶段状态。候选来源与回读就绪规则见 [DISTRIBUTION.md](DISTRIBUTION.md#31-分层运行时下载镜像就绪与诊断57)；下载失败时日志按层角色、发行 tag/target、资源文件名与逐源失败类型记录，错误汇总区分超时、HTTP 404 与校验失败，并在写日志前脱敏凭证、签名重定向参数与本机路径。
- 应用依赖通过校验后可独立启动工作台。如果 Marqdo 运行时引导失败，桌面壳记录原因并进入工作台，由工作台说明受影响的能力并提供「应用维护 → 首次启动」重试入口。安装包的发布 smoke 仍要求引导完成。
- 核心应用依赖缺失、校验不符、磁盘不足、解压失败或本地服务启动超时时，启动窗口结束活动进度条并显示具体原因、诊断日志入口与重试按钮；重试期间显示明确待处理状态，并保留上一个可用组合和用户数据。启动器用校验过的文件替换残缺的应用依赖缓存。
- 单实例由 `tauri-plugin-single-instance` 保证；第二次启动聚焦并复用已有窗口。
- 默认不常驻后台；关闭窗口即退出本实例拥有的后端进程树。

## 3.1 长任务进度规范

本节是 MQDH 桌面启动页、首次引导与 `/mqdh` 工作台共同遵循的通用长任务反馈规则，覆盖下载、摘要校验、解压、安装/切换、启动服务、初始化以及工作台上耗时的本地或网络任务：

| 场景 | 反馈要求 |
| --- | --- |
| 可预知的长操作 | 操作开始即显示进度条和当前阶段；其他等待超过 1 秒的前台操作，在原位置显示进度条。 |
| 存在可验证的总量 | 使用实际完成量与总量：下载与摘要校验按真实字节计量，解压按经过验证的文件/条目数或字节计量。提供阶段名称与读数，阶段达到实际完成点后结束。 |
| 暂无可靠总量 | 显示不定量（indeterminate）进度条和当前阶段；有真实已处理量时同步展示。等待服务、回调或网络时提供明确状态；百分比与剩余时间只来自可验证的数据，禁止伪造估算。 |
| 阶段切换、异常或重试 | 提供连续状态反馈，依次呈现下载、校验、解压、运行时准备与本地服务就绪。失败或超时立即结束活动进度条并显示原因、诊断入口与重试动作，保留上一个可用组合与用户数据。 |
| 交互与可访问性 | 保持窗口响应，重复触发有明确待处理状态。进度条提供 `role="progressbar"` 及对应 `aria-valuenow`/`aria-valuemin`/`aria-valuemax`（无总量时省略 `aria-valuenow`），配合 `aria-live` 状态文本，不依赖纯颜色或动画传达状态。 |

## 4. 安全边界

- capability 只有 `core:default`；WebView 没有通用 shell、任意文件、任意进程或
  sidecar 参数能力。
- 导航只允许 Tauri 本地页和**本实例实际监听**的 `127.0.0.1:<port>`；其它 URL 交给
  系统浏览器打开，不在应用内加载。
- 本地服务沿用既有 `/mqdh` 的 token、Origin/Host 与 CSRF 防护；壳不放松这些检查。
- 文稿 HTML/SVG 仍由 View 的只读安全模型渲染；桌面壳不把主动内容当可信代码。
- 模型凭据、私有知识、会话数据继续由现有 `MQDH_HOME` 策略保护，不进入安装资源、
  CI 归档或日志。

## 5. 数据目录与迁移

- 安装目录（只读应用资源）与 `MQDH_HOME`（用户数据）严格分离。
- 首次使用时，默认对话工作区在 `MQDH_HOME` 内创建。工作区注册表会复用已登记的工作区。
- 壳使用与 CLI/portable 启动器**完全相同**的 `MQDH_HOME` 解析顺序：
  `MQDH_HOME` 环境变量 → `XDG_DATA_HOME/marqdo-harness` → `~/.local/share/marqdo-harness`。
  用户从浏览器/portable 路径迁移到桌面安装后，不需要搬动知识、配置或运行时。
- 覆盖安装、失败安装、卸载默认保留 `MQDH_HOME`；显式清理数据必须另行确认。

## 6. 平台与产物

| 系统 | 目标 | 主产物 | 状态 |
| --- | --- | --- | --- |
| Linux x86_64 | `x86_64-unknown-linux-gnu` | `.deb`（`mqdh-<version>-linux-x86_64.deb`） | GitHub Actions 原生构建；真实安装验收按发布记录 |
| Windows x86_64 | `x86_64-pc-windows-msvc` | NSIS `-setup.exe` | GitHub Actions `windows-2022` 原生构建；签名/未签名状态按 run 记录 |
| macOS Apple Silicon | `aarch64-apple-darwin` | `.dmg` | GitHub Actions `macos-latest`（Apple Silicon）原生构建；无 Developer ID 时明确 unsigned |

三平台齐全才是一次完整 Epic 发行；在缺少原生 agent 时，允许维护者明确批准的
范围化 Linux Beta 发行，但必须在发行说明和根投影中如实标注缺失平台，不得把
Linux 包装成三平台完成。Windows/macOS 不接受 Wine、交叉编译或模拟窗口作为验收；GitHub Actions 原生 runner 的 run URL/head_sha 是唯一 CI 证据。

## 7. 构建与发布

```sh
# 应用层发行（不重建宿主）
pnpm install --frozen-lockfile
pnpm run build
bash scripts/tauri/build-app-only.sh

# 宿主发行（仅在宿主代码真实变化时）
bash scripts/tauri/build-linux.sh        # deb + smoke + 证据附加（Linux job）
node scripts/release.ts --version <v> --source "$(git rev-parse HEAD)" --assets .ci --publish
```

宿主版本在 `src-tauri/host-version.json` 独立维护；`--version` 同时报告宿主与应用版本，`release-evidence.json.host` 记录本次构建的宿主身份。本发行线的安装器文件名仍使用产品版本，避免破坏既有下载与证据路径；下一次宿主独立发行可以改用宿主 tag。

- 安装器构建环境：GitHub Actions `ubuntu-24.04` / `windows-2022` / `macos-latest`（Apple Silicon），Node 24.22.3、pnpm 11.28.5、Rust 1.100.0、Tauri CLI 2.13.0（固定版本）；本机 `scripts/tauri/build-image.sh` 仅用于开发期本地复现。
- `build-linux.sh` 从**同一冻结 SHA** 构建，deb 与 portable 归档来自同一生产树；
  对最终 deb 字节执行解包、`--version` 与 `--smoke`（真实启动内置后端并等待就绪）。
- 原生 lane 只构建产物（`pnpm run build:artifacts`），类型检查门禁由同 SHA 的 Linux lane 承担；Linux 的 deb 与 portable 归档来自同一冷安装验证过的生产树。
- 运行时归档按平台 staging：macOS 用 `scripts/tauri/stage-tree.sh` 保留 pnpm 符号链接树（顶层目录显式枚举，避免 libarchive 把 `tools`/`extensions` 这类同名子目录误排除）；Windows 用 `scripts/tauri/stage-tree-windows.ps1` 生成生产依赖的扁平 hoisted 树并把工作区链接替换成真实副本，保证干净主机解包不需要符号链接权限；两者都输出 gzip 归档以避开 NSIS 单文件 2 GiB 上限。
- `attach-installers.mjs` 把安装器摘要追加到现有 `mqdh-release.json` / `release-evidence.json` 的 `installers` 字段；不新建第二套清单。
- 发布只上传同一 SHA 的 CI 产物；安装包与归档不可变，不覆盖已有 tag/资产。

## 8. 更新策略

- 启动顺序固定为：`MQDH_INSTALL_ROOT/current.json` 的活动应用 + Node 组合 → 上一可用组合 → **安装器内嵌种子** → `MQDH_HOME/runtime` 迁移树。**种子必须优先于旧 runtime 树**：覆盖安装后旧 `runtime/mqdh-*` 可能仍存在，若它先被使用，启动器/界面已是新版而实际运行的是旧插件组合，会产生“插件页等 pluginManager、会话预设失败、市场仍走内网”的假故障。内嵌种子只用于首次安装与恢复，不得覆盖已经验证的活动组合。
- 应用层与 Node 层分别发行：普通应用更新只安装新的 `versions/<version>-<sha12>` 应用树，复用 `node/node-<version>-<target>-<sha12>` 层；Node 层变化时由同一更新事务安装并验证新层。
- Tauri 壳**不启用**静默 updater；更新中心只展示真实候选、目标平台、渠道、计划摘要、说明与官方下载。
- 用户确认绑定精确计划后，应用下载、校验、staging smoke、原子切换与回退由现有更新器完成；不要求重新安装 Tauri，不自动强制重启。
- 宿主安装器只在宿主原生能力、安全边界或系统集成真实变化时重建；应用层更新不触发 Tauri 构建。
- 应用更新与 CLI/Bundle/Tool 更新保持独立事务；更新计划只在依赖真实受影响时纳入 Node 层。

## 9. 明确未完成（不得写成 PASS）

- Windows NSIS 与 macOS DMG：GitHub Actions 原生 lane 已就绪（`mqdh-windows-release.yml` / `mqdh-macos-release.yml`）；真实产物与安装/启动证据以 run 记录为准，未通过的平台保持 BLOCKED。
- 安装器代码签名、Apple 公证：无凭据，unsigned；发行说明必须披露。
- 第二次真实发行 A→B 的更新提醒闭环：待第二次真实发行验证。
- 真实模型能力验收沿用 `STATUS.md` 的独立门禁。
