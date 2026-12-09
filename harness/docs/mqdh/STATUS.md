# Marqdo Harness 状态与门禁

本文件是 MQDH 现状的唯一产品状态来源。日期：2026-12-02。应用提交以 `git rev-parse HEAD` 为准；上游基线为 DSH `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`（标签 `dsh-v0.2.3-alpha.2`）。证据目录见 [evidence/](evidence/)。

**当前公共 Beta：** `0.1.0-beta.1`（2026-12-02 发布，源 `0f63ced004be9a9de69f897c3385558dfd753287`，
归档 `marqdo-harness-0.1.0-beta.1-x86_64-unknown-linux-gnu.tar.gz`，786,741,787 B，
sha256 `68cbb8f878af47a44a8e0ff7625b647ff4b8ac5817cda02e0a31fdc658fdcd7d`，
签名状态 `unsigned`）。根接受记录见主仓库
`docs/release-acceptance/mqdh-linux-x86_64-0.1.0-beta.1.json`；下载入口 <https://marqdo.com/download/>。
发行身份以 Gitea Release 资产为准，本文件只记录门禁状态。

状态定义：**PASS** 表示本仓库或本机真实命令已通过并记录；**PARTIAL** 表示实现存在且已覆盖主要路径，但门禁要求的一部分尚未验证；**UNVERIFIED** 表示未运行或环境不具备，不能当作通过；**FAIL** 表示真实失败。

## 仓库与上游（R）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| R01 历史/远端/许可 | PASS | fork 自 DSH 全历史；`origin` 为 Gitea 应用仓，`upstream` 为 Gitea DSH 镜像；MIT 与 `THIRD_PARTY_NOTICES.md` 保留。见 m0-baseline。 |
| R02 父仓 app 类型/gitlink | PASS（父仓） | 父仓 ADR 0002、`kind = "app"` 校验、`apps/harness` gitlink 与 catalog；负例覆盖路径/远端/嵌套/依赖方向。 |
| R03 planned/active 纪律 | PASS | 首轮以 planned 固定真实提交；激活提交登记 `entry = scripts/ci.sh`。 |
| R04 独立 clone 构建 | PASS | 对 `origin/main` 做 depth-1 独立 clone：`pnpm install --frozen-lockfile` 后 `pnpm run build` 10/10 gates PASS（235.73s），无父仓/兄弟源码。 |
| R05 上游基线 + 下游测试 | PASS | 上游 `pnpm run build` 10/10 gates PASS；下游 28 项测试 PASS（1 项网络安装测试由 `MQDH_TEST_INSTALL=1` 单独通过）。 |
| R06 上游同步演练 | UNVERIFIED | 当前镜像 HEAD 等于基线，没有更新的上游提交；`scripts/upstream.sh candidate` 已实现，未执行真实合并。 |
| R07 发布路径分离 | PASS | 删除上游发布/上传/桌面打包工作流；下游包名、命令、发行地址独立；仓库内无官方凭证。2026-12-03 起 Tauri 2 为唯一桌面封装（`docs/mqdh/TAURI.md`）。 |
| R08 无 Marqdo 生产源码副本 | PASS | 仓库只含应用代码；CLI/Bundle/Tool 由运行时安装；测试使用发布资产或自写 fixture。 |

## 安装与更新（E）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| E01 无 Marqdo 可启动 | PASS（对话待模型） | 无 Runtime 时 Web 启动成功，`/mqdh/api/status` 显示 `installed=false`；真实模型对话需模型凭据，见 S09。 |
| E02 真实 CLI/Bundle 安装 | PASS | `install.test.ts` 真实安装 rc.5/rc.6；API 安装 rc.6 校验资产 SHA-256、`SOURCE_SHA`、`RELEASE_INFO`、二进制与相邻 Bundle digest。 |
| E03 Tool install/list/remove | PASS | 通过 CLI 安装 `marqdo-knowledge` 0.1.0-beta.3，`record.json` 出现在隔离 Tool home；remove 后状态为空，再次安装成功。 |
| E04 Ext Package/lock | PASS | 应用不建立第二套 lock/解析器；Ext 的 manifest/lock/artifact 校验由 CLI 在 `run`/`call`/`sync --locked` 时执行。`tests/project.test.ts` 已用真实 CLI 验证篡改 `marqdo.lock` 摘要、篡改 `marqdo.yaml` 及修改依赖源码均被 `sync --locked` 拒绝。 |
| E05 四层一致性 | PASS | Runtime/Std/Tool 来自真实环境；Ext 由 CLI 锁管理；Knowledge 来自私人数据；未安装项显示不可用。 |
| E06 安装失败保留旧组合 | PASS | 坏版本/无候选不改变 `current.json`；下载/SHA/平台/解包失败清理 staging；`cleanup` 保护 active 与 rollback 目标。 |
| E07 更新只影响新任务 | PASS | `EcosystemManager` 持久化会话级环境固定表（`ecosystem/session-pins.json`），任务执行开始时按 `sessionId` 固定环境 ID，后续 `current.json` 切换不影响活跃会话解析，`cleanup()` 保护所有已固定环境直至显式释放；`tests/ecosystem.test.ts` 覆盖边界与回退。 |
| E08 未知来源/扩权审批 | PASS（工具层） | `marqdo_program`/`marqdo_ecosystem` 通过 `ctx.approval.request` 一次一授权；模型不能提供 URL/argv/安装根；单位测试覆盖 argv/路径拒绝。审批 UI 的真实浏览器流程见 S06。 |
| E09 通知与对账 | PASS | `AppUpdater` 实现按 `version:asset_sha256` 去重的持久化通知（`pending`/`seen`/`dismissed`/`installed`）、非重叠定时检查调度器（`startSchedule`，仅检查不自动下载/安装）、已验证版本的去重安装复用与 `reconcile` 历史资产保留对账；`tests/updater.test.ts` 覆盖完整闭环。 |
| E10 应用/运行时独立升级 | PARTIAL | 安装时校验 Analysis 3 / Observation 1；协议不兼容会拒绝。尚无跨大版本阻塞 UI。 |

## 执行与文稿（P）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| P01 单一文稿入口 | PASS | profile 只保留 `marqdo_program`；`preset-ptc` 与 `tool-executor-ptc` 在产品组合中关闭（`bundle.test.ts`）。 |
| P02 静态发现来自 Analysis | PASS | `marqdo_find`/`marqdo_check` 解析 `check --emit` 的 Analysis revision 3；真实 fixture 返回函数身份与签名。 |
| P03 合法 `.mq.md` 与拒绝旧语法 | PARTIAL | CLI 的 check/run 是唯一语法与执行者；未做真实模型生成文稿的验收。 |
| P04 多步纯计算 | PASS（fixture） | factorial `n=5` 真实得到 `{\"type\":\"int\",\"decimal\":\"120\"}`；独立期望由测试固定。校准任务 A 见 P10。 |
| P05 Observation 校验 | PASS | 校验 schema、run_id、连续 seq、唯一终态、Analysis digest、stdout 与 snapshot 一致性；缺失/重复/摘要不符均失败。 |
| P06 失败/超时/取消 | PARTIAL | 真实除零运行得到 `failed` + `runtime.division_by_zero`；进程超时/取消与进程组清理有单元测试；CLI 级超时/取消待补。 |
| P07 ValueWire | PASS | 超过安全范围的整数被拒绝；`decimal` 字符串原样保留。 |
| P08 只读检查/源变更重检 | PASS | check/read 不执行；源 digest 变化使证据 `stale`，重新 check 才可再次执行。 |
| P09 View 离线导出 | UNVERIFIED（上游缺口） | `marqdo-view` 0.3.0 的 `view export` 没有接受既有运行身份的公开参数；已开 [marqdo-view#15](https://github.com/cflmy/marqdo-tool/issues)。Harness 不自行渲染结果。 |
| P10 真实模型任务 A | UNVERIFIED | 当前环境没有可用模型凭据；没有用 fixture 冒充。 |

## 私人知识与复用（K）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| K01 无账号本地集合 | PASS | 集合/导入/查看全部本地；无账号、Git 或公共服务。 |
| K02 Markdown 导入 + 真实编译查询 | PARTIAL | 真实 `marqdo-knowledge compile/query` 已通过，命中带源路径/摘要/span/通道；OKF 完整兼容未验收。 |
| K03 重名/变更/删除精确定位 | PARTIAL | 每条命中携带集合+相对路径+摘要；源摘要不匹配标记 stale。重名标题的专项负例待补。 |
| K04 恶意知识不触发执行 | PASS | `.mq.md`、`@exec` 区域、符号链接、越界路径、危险类型、超限均拒绝；知识无执行入口。 |
| K05 启停/删除/导出/索引重建 | PASS | 单元测试覆盖；原始外部文件不被修改。 |
| K06 远程上下文仅批准片段 | PARTIAL | `knowledge_search` 只返回有界片段与来源，未启用集合不会检索；尚未接入模型请求的逐请求审计 UI。 |
| K07 用户审核后保存候选 | PASS（API/单元） | `POST /mqdh/api/runs/<id>/candidate` 要求 completed + fresh + 显式确认，生成无 `@exec` 的静态知识文档并进入私人索引；单元测试覆盖拒绝多行标题与可检索性。浏览器按钮流程属 S06。 |
| K08 任务 B 真实复用 | UNVERIFIED | 依赖真实模型；`marqdo_program` 复用同一文稿与函数身份、且每次生成新 run_id/新证据的能力已具备。 |
| K09 旧证据标记 | PASS | 源变更后记录 `stale`；不把旧结果当新运行。 |

## 安全、产品与交付（S）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| S01 loopback 与同源 | PASS | 默认 loopback；`/mqdh` API 拒绝 cross-site/错误 Host/不匹配 Origin；跨站请求返回 403。 |
| S02 密钥与遥测 | PARTIAL | 子进程使用 allowlist 环境；bundle 关闭 telemetry/session upload/DeepSeek log；未做网络抓包核对。 |
| S03 文件/进程/网络边界 | PARTIAL | 路径/符号链接/argv/进程组/超时/输出上限有测试；OS 级隔离依赖 DSH 沙箱，未声称强隔离。 |
| S04 插件/profile 旁路 | PASS | `plugin-manager` 保留但 `allowPackageInstall: false`；模型 `tool-plugin-manager` 关闭；用户只能开关/配置已随附 bundle，不能安装或移除任意包。 |
| S05 工作区隔离 | PARTIAL | 工作区显式且路径受控；未实现每任务独立目录与跨工作区审计。 |
| S06 浏览器真实交互 | PARTIAL | 市场、View 阅读与五组生态目录已用 Playwright 真实浏览器覆盖刷新/详情/安装/启用/撤销/阅读/知识命中/键盘/窄窗口/暗色；知识导入与执行审批的完整浏览器流程仍未运行。 |
| S07 诊断脱敏 | PASS（本地/替身） | 捕获→脱敏→本地报告→显式提交全链路由 `tests/diagnostics.test.ts` 覆盖；真实公网 Gitea 权限与模板未验证，见 DIAG-03/05。 |
| S08 独立归档冷安装 | PASS（发布审计） | 发布归档内置 Node + `install.sh`；从公开发布字节冷安装后 `mqdh --version`（0.1.0-beta.1）、`doctor --json`、`--dump-config` 通过，匿名回读 sha256 与发布证据一致。第二台干净主机仍 UNVERIFIED。 |
| S09 CI/真实模型/发布 | PARTIAL | 发行提交 `0f63ced` 的独立 Woodpecker pipeline **#50 success**（clone/install/build/test，无根仓 checkout、无 CLI 编译）；应用 Release 已发布并回读。真实模型两轮验收仍 UNVERIFIED。 |
| S10 父仓组合验收 | PASS（父仓） | 父仓 Node app lane 使用同一 CLI/Bundle 候选；app optional，不阻塞 CLI 独立发行。 |
| S11 产品级 AI 可读入口 | PASS（本仓） | `docs/mqdh/index.mq.md` 为产品层唯一入口，`docs/mqdh/README.md` 指向；39 个相对链接在提交前核对存在；上游隔离/STATUS 权威声明与关键不变量在入口可见。完整 `pnpm run doc-sync` 在本下游 fork 基线不通过（既有 `docs/mqdh/` 文档缺双语/单行段落规范），文档门禁保持 UNVERIFIED，不用入口 PASS 冒充文档 gate。 |

## 网络出口（NET）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| NET-01 用途/目标策略与统一客户端的拒绝码 | PASS | `tests/network.test.ts`：默认允许/拒绝、userinfo、scheme、metadata、offline、loopback/private 显式授权。 |
| NET-02 代理、NO_PROXY、镜像与离线 | PASS（本机） | HTTPS CONNECT + 测试 CA、镜像选择、离线拒绝；`https://` 代理/SOCKS 与真实企业代理未验证。 |
| NET-03 重定向/私网/metadata/大小/超时负例 | PASS | 每一跳重新 classify；非 GET 重定向拒绝；大小/超时/摘要不符 fail-closed。 |
| NET-04 Bootstrap/Distribution/Diagnostics 接入，删除散落 fetch | PASS | 组件发现、下载、更新、Issue 提交均走 `EgressClient`；CI 新增产品源码 `fetch(` 扫描。 |
| NET-05 企业内网/隔离网演练与文档 | UNVERIFIED | 需要真实企业代理/隔离网环境，不以 mock 冒充。 |

## 首次启动（BOOT）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| BOOT-01 状态机、候选解析、staging、校验、doctor | PASS（本机） | `bootstrap.test.ts` 在 glibc 2.43 主机真实安装 rc.6，`doctor` overall=ok；CI bookworm glibc 2.36 按 CLI 合同被拒绝并 skip。 |
| BOOT-02 首次启动 Web 向导、真实进度、CLI bootstrap | PASS | `/mqdh/api/bootstrap` 与 `/mqdh` 页面实测；真实下载字节进度与步骤状态。 |
| BOOT-03 断点/恢复/并发锁、失败回滚、离线包 | PARTIAL | staging 清理 + 单实例锁 + 失败不切换已实现并测试；离线目录安装已实现；真实弱网/断网与续传演练未运行。 |
| BOOT-04 Knowledge/View 默认 Tool 安装与真实 smoke | PASS | knowledge v0.1.0-beta.3、view v0.3.0 安装成功；知识 compile/query hits=3；view 工具能力仍受上游接口限制（P09）。 |
| BOOT-05 跨平台验证、repair、发布候选 | PARTIAL | `repair` 已实现并测试；Windows 离线 bootstrap 已在本机真机验证（内置 `runtime-deps`，真实 check/call smoke=120），macOS 引导未验证。 |

## 诊断（DIAG）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| DIAG-01 错误模型、捕获点、report schema、脱敏器 | PASS | `diagnostics.test.ts`：路径/secret/敏感键/cause chain 脱敏，写入前完成。 |
| DIAG-02 `mqdh report` + `/mqdh` 报告页 + 预览/删除 | PASS | CLI/Web 路由与页面已实现；预览返回完整 title/body。 |
| DIAG-03 Gitea Issue 提交、目标仓路由、模板、去重/限额 | PASS（真实 Gitea + 替身） | 真实 Gitea 私有夹具创建 Issue/去重评论/404 失败路径已验证（`docs/evidence/2026-12-01-feedback-real-gitea-e2e.md`）；替身覆盖附件 multipart 与小时限额。真实组织权限矩阵仍有限。 |
| DIAG-04 离线队列、附件选择、结果回填 | PASS | `--offline` 入队；附件仅从报告目录读取；issue URL 回填索引。 |
| DIAG-05 真实失败演练、负例/安全测试、发布证据 | PARTIAL | 已做真实 Gitea app-area 提交/去重/404/离线入队；真实 Bootstrap/知识/CLI 失败样本、附件真实上传与离线恢复全流程未全部运行，不得写成 PASS。 |

## 发行与更新（DIST）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| DIST-01 清单 schema、命名、tag/证据、Linux tar 冷安装 | PASS（已发布） | `mqdh-v0.1.0-beta.1`：`mqdh-release.json` + `.sha256` + `release-evidence.json`（含 `cli@63562d8…` 运行时依赖）；归档 786,741,787 B / sha256 `68cbb8f8…`；冷安装/`doctor`/`dump-config` 通过；未签名。0.2.0-beta.1 起安装器摘要追加到同一清单。 |
| DIST-02 Linux `.deb` 安装器 | PARTIAL | 3.1.0-beta.1 `.deb` 已在 GitHub Release 发布并匿名回读（`mqdh-3.1.0-beta.1-linux-x86_64.deb`，2,000,976 B，sha256 `8f99f9ef…`，`unsigned`）；`scripts/tauri/build-linux.sh` 覆盖原生 `dpkg -i`、启动 smoke、覆盖升级、卸载与 `MQDH_HOME` 用户数据保留校验；OS 签名与图形交互验收仍标 `UNVERIFIED`。 |
| DIST-03 macOS/Windows 构建与冷安装 | PARTIAL | 3.1.0-beta.1 原生 `.dmg`（2,644,190 B，sha256 `4897a827…`）与 NSIS `.exe`（1,255,302 B，sha256 `f807642d…`，Windows run `47371796169`）已发布并匿名回读；`build-macos.sh` / `build-windows.ps1` / `stage-tree-windows.ps1` 覆盖无重解析点装配、原生安装/启动/覆盖升级/卸载与 `MQDH_HOME` 保留校验；Apple 公证与 Windows Authenticode 签名因缺受保护凭据保持 `unsigned` / `UNVERIFIED`。 |
| DIST-04 签名、SBOM、代理/镜像、离线安装 | PARTIAL | Ed25519 清单签名/验证与测试密钥通过；官方密钥、SBOM、离线应用更新未运行。 |
| DIST-05 更新检查/安装/回退、通知与对账 | PARTIAL | `update check` 对真实 Release 可用；`install/rollback` 仍只用本地发布服务器完成真实切换与回退；自动下载/安装按政策关闭，通知/对账未实现。 |
| DIST-06 应用层 + Node 层独立身份与宿主活动组合 | PARTIAL | `mqdh-release.json` 使用应用层 `asset` + `node_artifact`；`MQDH_INSTALL_ROOT/current.json` 记录 app+node 组合；Tauri 宿主启动先读活动组合，种子仅恢复。真实公开发行尚未生成新清单。 |
| DIST-07 更新计划与授权绑定 | PASS（单元/本地替身） | `mqdh update plan` 生成稳定 `plan_id`；`install --plan` 在基线与目标变化时返回 `update.plan_changed`；Node 层复用与回退有真实归档测试。真实网络发布候选待发行验收。 |

## 生态目录、局部调用与阅读（CAT）

| 门禁 | 状态 | 证据或限制 |
| --- | --- | --- |
| CAT-01 固定顺序 Runtime/Tool/Std/Ext/Knowledge 与真实来源 | PASS | 固定五组同工作台浏览器回归：真实 rc.6 Runtime + Bundle 17 模块 + View Tool + 锁定 Ext 项目 + 私人知识集合；组顺序、真实状态、Knowledge 同集合入口、市场行键盘 Enter、窄窗口/暗色均通过，0 外部请求、0 page error。见 [目录证据](evidence/2026-11-29-catalog.md)。浏览器态 Runtime 缺失负例已通过（空 home 五组仍可用、0 mutating request）；下载中断/候选校验失败浏览器负例仍为 UNVERIFIED。 |
| CAT-02 打开、筛选、查看详情无自动安装/执行 | PASS | `/ecosystem` 只做本地状态与文件读取；候选检查、项目锁检查、Tool 移除均由按钮显式发起。 |
| CAT-03 Ext 锁语义（声明/锁差异/权限） | PARTIAL | 应用不解析第二套依赖图；显示 `marqdo.yaml`/`marqdo.lock` 存在性与摘要，显式按钮调用 CLI `sync --locked --json`/`lock`，错误原文展示；项目导入由 CLI `add` 写声明。 |
| CAT-04 真实浏览器与主题回归 | PASS（市场工作台） | Playwright Chromium 149 真实打开 `/mqdh`：无 page/console error、无外部请求、键盘焦点与 Enter 打开详情、420px 窄窗口、明/暗主题截图；证据见 [市场证据](evidence/2026-11-29-market.md#6-真实浏览器与主题回归)。完整五组目录的浏览器遍历仍属 CAT-01。 |
| CAT-05 动态市场来源、缓存/变更探测、离线目录 | PASS | `market.test.ts` 覆盖默认来源、目录发现、new/changed/stale、TTL、来源隔离、摘要/链接拒绝；真实 Gitea 通过 topic 发现 knowledge/lint/view，prove 无资产如实 warning；离线刷新保留官方旧条目并标记 `offline`，目录来源仍 `ok`。见 [市场证据](evidence/2026-11-29-market.md)。 |
| CAT-06 用户级能力存储、安装/激活、启用/撤销与模型可见性 | PASS | 能力载荷写入 `MQDH_HOME/capabilities/store`；Tool 注册到当前 Runtime 隔离 Tool home；未启用时 `visible=[]`，全局启用后出现，撤销后立即消失；安装/激活/导入/锁/卸载写审计。真实 rc.6 + view 0.3.0 已跑通。 |
| CAT-07 安装→项目导入门禁与 CLI 锁 | PASS | 未安装返回 `extension.not_installed`；已安装 ext 复制到 `marqdo-vendor/<alias>` 后由 CLI `add` 写声明、CLI `lock` 生成锁、`sync --locked` 通过；应用不写锁。真实浏览器完成启用项目→导入→生成锁→卸载被引用拒绝。 |
| CAT-08 更新/卸载与项目引用 | PASS | 新版本安装后 `pending_activation=true`、旧版本保持激活，显式 `activate` 才切换；被 `marqdo.yaml`/`marqdo.lock` 引用时卸载返回 `extension.project_referenced`，强制卸载需显式 `force`；运行证据绑定锁摘要，重新锁后旧证据 stale。 |
| CAT-09 市场浏览器/键盘/窄窗口/暗色回归 | PASS | Playwright Chromium 149：刷新、详情、安装、启用当前项目、撤销、搜索无网络副作用；`market-refresh` 聚焦、行 Enter 打开详情；420px 窄窗口与 dark 媒体截图；0 external request、0 page error。 |
| READER-01 文稿/知识复用 Marqdo View 只读阅读 | PASS | 已用正式发布的 `marqdo-view v0.3.1`（归档 SHA-256 `45b71127…`，二进制 SHA-256 `04b4bd4c…`）+ `marqdo 3.0.0-rc.7` 复验 `export --embed`：工作区 `.mq.md` 与私人知识 `.md` 共用 `ReaderService` 桥接与同一 View 制品，校验 manifest/源/二进制/锚点与缓存文件读取时 SHA-256 防篡改，补齐 `embed_unsupported` 降级与 `packageFreshness` 失效检查；`tests/reader.test.ts` 6/6 PASS，iframe 仅 `allow-same-origin`、HTML CSP 禁脚本与外链；浏览器与主题证据见 [reader 证据](evidence/2026-11-29-reader.md)。 |
| SCOPE-01 局部调用、规则审阅与跨会话复用 | PARTIAL | 已落地 `ScopedStepStore`（绑定文稿/函数/签名/Analysis/lock/规则版本/权限/预算/会话固定环境，拒绝越界与变更后旧范围执行）与真实 CLI 回归（`tests/scoped-reuse.test.ts`：采购规则 v1/v2 推荐/平票/无解/旧版留存、双比特纯态二元熵边界与跨会话知识检索新 `run_id` 复用、lock 变更 stale 与 E07 环境隔离）。真实远端模型对照实验（token/澄清计数）与浏览器审批流程仍待模型凭据与浏览器验收。 |

## 明确边界

公共知识共享插件、知识市场、多租户、云托管、桌面签名、独立 TUI、完整 DSH host-binding PTC、自动发布用户成果均不在首版范围。未验证限制不得在发行说明中改写为通过。
