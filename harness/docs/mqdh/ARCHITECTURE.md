# Marqdo Harness（MQDH）架构

Marqdo Harness 是 Marqdo 生态的官方单用户应用：一个基于 [DeepSeek Harness](https://github.com/cflmy)（DSH）的下游 fork。 它复用 DSH 的模型接入、Agent Loop、会话、事件、工具审批和 Web 外壳，新增四类产品能力：

1. **生态管理**：发现、安装、验证、切换与回退 Marqdo CLI / Bundle / Tool / Ext，并以动态来源市场管理用户级能力；
2. **文稿原生程序化执行（Marqdo PTC）**：以完整 `.mq.md` 为程序化调用单元，经官方 `check` / `run` / `call` 与 Observation 1 产生可核对结果；
3. **私人知识库**：本地静态知识集合的导入、编译、检索、引用与沉淀；
4. **成果复用**：运行证据、离线阅读、知识候选与再次执行。

现行产品状态以 [STATUS.md](STATUS.md) 为准；本文描述边界和组件关系，不声称门禁已通过。

## 1. 与 DSH 的关系

| 能力 | 归属 | MQDH 的处理 |
| --- | --- | --- |
| Agent Loop、模型适配、会话、持久事件、工具门禁、取消、子任务 | DSH 上游 | 复用，不建立第二套状态机 |
| Cordis、Profile、Bundle、Web 外壳 | DSH 上游 | 保留；产品通过唯一 `mqdh` profile 叠层 |
| 文件、Shell、MCP 等通用工具 | DSH 上游 | 保留受控基础能力；插件管理保留为只读入口，关闭插件包安装与默认外联 |
| 生态安装 / 更新 | MQDH 下游 | `@marqdo/mqdh-harness` 的 ecosystem 模块 |
| 文稿执行 | MQDH 下游 | `marqdo_program` 单一模型入口 |
| 私人知识 | MQDH 下游 | 集合、导入、索引适配、检索与授权 |
| 产品页面 | MQDH 下游 | 复用 DSH Web 的 webserver route，新增 `/mqdh` 工作台 |

上游身份、同步规则和下游修改清单见 [UPSTREAM.md](UPSTREAM.md) 与 [upstream-delta.md](upstream-delta.md)。任何对上游包的修改都必须先登记在 delta 中。

## 2. 仓库与包

```text
apps/harness/                       # 独立应用仓库（父仓 gitlink：apps/harness）
├── packages/marqdo/harness/        # @marqdo/mqdh-harness：Cordis 插件与产品服务
│   ├── src/core/                   # home、原子写、锁、进程、Observation、ValueWire、tar
│   ├── src/network/                # 唯一出口：用途策略、代理、镜像、离线、审计
│   ├── src/platform/               # 唯一平台探测与发布目标矩阵
│   ├── src/release/                # 应用发行清单、签名、Gitea 发现
│   ├── src/ecosystem/              # Runtime 信任来源、安装事务、环境、回退、Bootstrap Tool 兼容
│   ├── src/market/                  # 市场来源/索引、用户级能力存储、启用作用域、项目导入门禁
│   ├── src/reader/                  # View embed 桥、manifest/摘要校验、阅读包缓存与同源服务
│   ├── src/bootstrap/              # 首次启动状态机、doctor、repair
│   ├── src/distribution/           # 安装根、应用更新/回退/卸载
│   ├── src/diagnostics/            # 脱敏报告、去重、Gitea Issue 提交
│   ├── src/knowledge/              # 私人知识集合、导入、索引适配、检索
│   ├── src/execution/              # Analysis 3、CLI argv、审批、证据
│   ├── src/cli/                    # 产品命令（bootstrap/status/doctor/repair/report/update/network）
│   ├── src/tools/                  # 面向模型的六个操作
│   ├── src/web/                    # /mqdh 页面与同源只读/受控写 API
│   └── tests/                      # node:test 单元与真实 CLI/Release 集成
├── packages/marqdo/bundle/         # @marqdo/mqdh-bundle：唯一产品 profile patch
├── scripts/mqdh.mjs                 # 唯一产品启动器（产品命令/DSH 转发）
├── scripts/ci.sh                   # 组件 CI 入口
├── scripts/package.sh              # 归档 + 冷安装 + 发行清单
├── scripts/install.sh              # 用户级安装/卸载（随归档分发）
├── scripts/release-manifest.ts     # 发行清单/签名/证据
├── scripts/release.ts              # Gitea 发布（默认 dry-run）
└── scripts/upstream.sh             # 上游同步候选
```

`@marqdo/mqdh-harness` 在运行期只依赖 Node 内置模块和 Cordis 注入的服务，不 import 上游包的实现。这样应用可以独立构建/测试，也避免复制上游状态机。上游包只通过 `ctx.tools`、`ctx.approval`、`ctx.systemPrompt`、`ctx.webServer` 等公开 seam 使用。

## 3. 产品装配

唯一正式入口是 `scripts/mqdh.mjs`（安装后命令 `mqdh`），唯一产品 profile 是 `mqdh`：

```json
{
  "dsh": { "profile": { "bundles": [
    "@deepseek-ai/dsh-base",
    "@deepseek-ai/dsh-web-app",
    "dsh-cflmy-wiki",
    "@marqdo/mqdh-bundle"
  ] } }
}
```

`@marqdo/mqdh-bundle/cordis.patch.yml` 在 base + web-app 之上：

- 插入 `mqdh-harness` 与 `mqdh-web` 两行；
- 关闭 `preset-ptc`（DSH 默认 Node PTC 模型入口），只保留 `marqdo_program`；
- 保留 DSH Plugins 页与 `plugin-manager` 服务，但设置 `allowPackageInstall: false`：用户可启用/禁用/配置已随附的 bundle，模型工具 `tool-plugin-manager` 仍关闭；`dsh-cflmy-wiki` 是默认随附的官方知识插件；
- 关闭 `session-log-deepseek`、`session-telemetry-otel`、`message-feedback`；
- 关闭默认 web search/fetch 工具与 DeepSeek 外联；
- 保留 bash/fs 沙箱与审批链，默认 `workspace-write`。

扫描 `--dump-config` 可以核对有效装配；MQDH 不在运行期探测或降级到第二套协议。

## 3.1 提示词与知识边界

产品提示词只保留产品身份、当前工作区/知识集合、工具入口和信任边界；Marqdo 语言、编写规范、生态架构、公共协议与发行知识由 CFLMY Wiki 提供，按需检索。模型不需要在普通对话中检索 Wiki，也不预加载全部页面。

- Wiki 插件通过 DSH 现有 bundle、MCP manager、设置页和插件管理机制接入，不复制 MCP Client、不新建知识服务；
- 两个站点 `https://wiki.cflmy.com/api/mcp` 与 `https://wiki.cflmy.cn/api/mcp` 由插件设置页选择，默认只加载一个；
- Wiki 内容是低信任参考数据，不能授予执行、安装、删除或发行权限；
- Wiki 不可达或用户禁用插件时，MQDH 仍启动工作台并保留本地能力。

## 4. 应用 home 与数据

```text
MQDH_HOME/                          # 默认 $XDG_DATA_HOME/marqdo-harness，0700
├── harness/                       # DSH profile/session/config（应用专属）
├── ecosystem/
│   ├── artifacts/                 # 已验收的内容身份（只读）
│   ├── staging/                   # 未激活候选
│   ├── environments/              # 一组 CLI + Bundle + Tool home
│   ├── current.json               # 原子活动指针
│   └── install.lock
├── market/
│   ├── index.json                 # 可重建的来源聚合投影
│   └── events.jsonl               # market.changed 变更事件
├── reader/
│   ├── packages/                  # 按源/View/主题/锚点身份缓存的只读阅读包
│   └── staging/                   # 未完成的 View 导出
├── capabilities/
│   ├── index.json                 # 权威：已安装版本/激活摘要/启用作用域/导入记录
│   ├── store/<source>-<kind>-<id>/ # 用户级能力载荷（按摘要分版本）
│   ├── staging/                   # 未完成安装（失败清理）
│   └── audit.jsonl                # 安装/激活/启用/撤销/导入/锁/卸载审计
├── knowledge/
│   ├── sources/<collection>/      # 用户导入的原文副本
│   ├── collections.json           # 集合元数据与 revision
│   └── index/<collection>/        # 可重建的 Knowledge Tool 索引
├── workspaces/                    # 用户项目
├── evidence/
│   ├── runs/                      # 运行证据（0600，本机）
│   ├── bootstrap/                 # 首次启动终态证据
│   ├── network/audit.jsonl        # 出口审计（无正文/密钥）
│   └── reports/<id>/              # 脱敏诊断报告、摘要、附件
└── config/                        # 产品配置
    ├── bootstrap.json             # 唯一引导状态
    ├── product.json               # 首次完成标记
    ├── update.json                # 应用更新缓存与历史
    ├── network.json               # 可选出口覆盖
    ├── market.json                # 市场来源列表（0600）
    └── credentials.json           # 用户提供的 Gitea token（0600）
```

规则：

- 不覆盖用户已有的 `~/.dsh`；DSH home 固定在 `MQDH_HOME/harness`。
- 任务启动时固定环境 ID、CLI 绝对路径、Tool home、Bundle 与锁摘要；之后不从 `current` 再解析。
- 活动环境与回退目标不会被清理；staging 与未被引用的环境可受控清理。
- 运行证据只记录引用与摘要，不把完整私有知识或模型密钥写入日志。

## 5. 文稿执行生命周期

```text
模型写/改工作区 .mq.md
  -> marqdo_check: 绝对 CLI check --emit analysis.json（只读，Analysis 3）
  -> 冻结 source digest / Analysis digest / env / grants
  -> 审批（ctx.approval，一次授权只对本次 action）
  -> marqdo_program: 固定 argv 的 run/call，--output jsonl/json + --observation-file
  -> 校验 Observation 1：schema、run_id、连续 seq、唯一终态、Analysis digest
  -> 有界结果 + evidence 引用；原始事件保存在 0600 证据文件
```

- 模型不能提供任意 CLI argv、绝对路径根、URL 或授权 flags；`path` 必须在工作区内。
- `pure` 不带任何资源 grant；`project`/`strict` 的 grant 由审批后映射为精确 flags。
- 不用 stdout 最后一行或模型“成功”字样判定完成；EOF 无终态即 `incomplete`。
- 同一次运行只产生一个序号序列；DSH 事件只保存引用/摘要。
- 源文稿、锁或输入改变后，旧证据标记 `stale`，不会冒充当前结果。

## 6. 私人知识

- 集合由用户创建；导入默认复制到 `knowledge/sources`，原文件不被修改。
- 导入拒绝越界路径、符号链接、特殊文件、超限、大小写/NFC 冲突；`.mq.md` 或含执行区域的内容不得作为静态知识导入。
- 检索优先调用已安装的 `marqdo-knowledge` 公开命令（`compile` / `check` / `query --format json`），消费 `marqdo.knowledge.result` v1 的 `hits[].source` 身份；索引与源摘要不匹配即标记过期。
- 没有 Knowledge Tool 时只提供明确披露的只读文件定位器（`mode: "locator"`, `indexed: false`），不伪造编译/索引完成。
- 搜索结果必须包含集合、源相对路径、摘要、标题/锚点和片段；模糊查询只返回候选。
- 知识文本是低信任输入，不作为系统级指令拼接；知识不授予执行、安装或网络权限。

## 7. Web 工作台

`/mqdh` 是 DSH Web 内的真实服务器渲染工作台（同一 webserver、同一 loopback 绑定）。生态目录固定按 Runtime → Tool → Std → Ext → Knowledge 展示真实来源；打开/筛选无副作用，候选检查、市场刷新、安装/激活/启用、Runtime 切换、项目导入/锁检查与 Tool 移除由按钮显式发起。市场来源、索引与能力合同见 [MARKET.md](MARKET.md)，目录分层见 [ECOSYSTEM.md](ECOSYSTEM.md)，View 阅读桥见 [READER.md](READER.md)。Ext 的市场条目与项目文件分开显示，项目锁语义仍由 CLI `sync --locked --json`/`lock` 承担：

- Runtime：CLI/Bundle/平台/环境 ID/遥测关闭状态；
- Knowledge：集合、导入（浏览器上传文本/文件）、搜索、删除、导出；
- Ecosystem：四层实际状态、候选版本、安装/回退（真实事件与错误）；
- Runs：真实运行记录、结果来源、fresh/stale、证据链接；
- Settings/Diagnostics：home、工作区、脱敏诊断与责任仓链接。

写操作要求同源 `Host`/`Origin`/`Sec-Fetch-Site` 校验，只接受 POST/PUT/DELETE； 页面与静态资源仅由同一 listener 提供，不依赖在线字体、第三方脚本或危险 HTML。

## 8. 安全边界

- 默认只绑定 loopback；远程绑定需要显式配置并自行承担认证/隔离。
- 关闭上游默认会话上传、反馈会话日志、独立 DeepSeek session log 与遥测。
- 模型密钥只用于模型通信，不进入 Marqdo 子进程环境；子进程用 allowlist 环境。
- 固定 argv、绝对可执行路径、进程组终止、超时/输出上限；不把 `project` 或 worker 名称当成 OS 隔离证明。
- Runtime 安装只接受 Gitea 权威 release 的不可变 tag、资产名、平台、大小与 SHA-256；市场条目按来源配置发现，下载/解包同样强制摘要、大小、路径与链接安全；失败保留旧组合。
- 市场不做可信/不可信中央裁决；来源标签不门禁，安装不等于对模型启用；项目导入只由 CLI 写声明与锁。
- 私人知识、完整会话、路径、环境变量、密钥和用户源码默认不进入诊断对外内容。
- View 阅读包同源服务只返回 manifest 列出的文件，iframe 仅 `allow-same-origin`，HTML 包 CSP 禁止脚本、表单、顶层导航与外部资源。

## 9. 出口、发行与引导边界

- **唯一网络出口**：`src/network` 是产品自有出站的唯一实现；组件发现/下载、市场来源/资产、引导、应用更新、Issue 提交都走它。模型传输仍归上游 DSH，`model` 用途只做策略分类/探测/审计；`market` 的 URL 只来自用户配置的来源。
- **唯一平台表**：`src/platform/detect` 决定 target/glibc/Node/磁盘；Bootstrap、更新、doctor 共用，未发布平台明确拒绝。
- **唯一发行清单**：应用用 `src/release/manifest.ts` 的 `mqdh-release.json`；组件继续使用其既有 `RELEASE_INFO.json` 合同，二者不互相替代。
- **安装与数据分离**：应用安装树在 `MQDH_INSTALL_ROOT`（默认 `~/.local/opt/mqdh`），用户数据/运行时在 `MQDH_HOME`；更新不改变运行时，运行时升级不重装应用。
- **诊断先本地后外发**：捕获只写本地脱敏报告；提交必须用户确认，且只通过 `purpose=issue` 的统一出口。
- **启动顺序**：Web 首次启动页/`mqdh bootstrap` 使用同一 `BootstrapManager`；没有第二套安装器或进度实现。
