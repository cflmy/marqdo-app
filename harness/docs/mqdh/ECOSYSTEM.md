# 生态目录：发现、市场与能力边界

生态目录回答两个不同问题：**有什么可用**（发现）和 **是否允许现在使用**（授权）。发现应尽量开放；授权必须由用户显式完成。市场是来源聚合视图，不是中心化商店，也不是第二套依赖解析器。

## 1. 分层规则

| 层 | 未安装时可浏览 | 可执行动作 | 权威来源 | 禁止 |
| --- | --- | --- | --- | --- |
| Runtime | 是：受信任 CLI/Worker + 相邻单一 Bundle 候选 | 显式确认后安装/切换；失败保留当前组合 | 权威 Gitea Release 的 tag、资产名、平台、大小、SHA-256、`RELEASE_INFO`、Bundle digest、协议 | 任意 URL、模型提供版本/argv、静默升级 |
| Tool | 是：市场来源中的 `tool` 条目 | 安装到用户级能力存储并注册到当前 Runtime 的隔离 Tool home；显式启用后才对模型可见 | 来源 Release 资产与 `tool.json`；条目元数据由市场投影 | 任意包名/URL、自动安装、静默启用 |
| Std | 安装 Runtime 后按命名空间浏览；未安装时说明“随 Bundle” | 只随 Runtime Bundle 安装/升级 | 已验证 Bundle 的 manifest 与模块清单 | 单模块下载、单模块启停、第二套模块索引 |
| Ext | 是：市场来源中的 `ext` 条目，以及当前项目 `marqdo.yaml`/`marqdo.lock` | 安装到用户级能力存储；显式启用；项目导入由 CLI `add` 写声明、CLI `lock` 生成锁 | 来源 Release/目录资产；项目声明与锁的语义由 CLI 校验 | 第二套依赖锁/解析器、应用直接写 `marqdo.lock`、把安装当运行授权 |
| Knowledge | 只显示用户自己的集合、来源与索引状态 | 导入、重建、检索、删除 | 同一私人知识集合 | 公共知识商店、第二套集合/索引、执行授权 |

“锁存在”不等于“运行授权”；实际调用仍由 CLI 的权限模型和 DSH 审批逐步决定。

## 2. 市场不是中央商店

- 市场索引是**可重建投影**，由 `MQDH_HOME/config/market.json` 中用户配置的来源聚合而成；产品源码不保存 owner、仓库或条目清单。
- 来源可以是 Gitea（通过 topic、显式仓库或 owner 发现 Release）、本地/离线目录；新增来源、仓库、Release 或条目不需要修改 MQDH 源码。
- 市场展示来源、版本、摘要、签名/`unsigned`、权限、effects、依赖与已知风险，但不做“可信/不可信”中央裁决；来源标签不构成浏览或安装门禁。
- 完整性、路径安全与格式校验仍然强制：摘要、大小、归档链接/越界、清单字段、平台不兼容都会拒绝。技术安全不等于信任背书。
- 不同来源的同名条目以 `source:kind:id` 区分，不自动合并或覆盖；已安装版本由摘要锁定。

完整合同见 [MARKET.md](MARKET.md)。

## 3. 四个状态

| 状态 | 含义 | 所有者 | 进入下一状态的条件 |
| --- | --- | --- | --- |
| `listed` | 市场来源中可见的条目 | 市场索引（可重建） | 用户选择安装 |
| `installed` | 已解包到用户级能力存储，摘要、大小、路径与清单校验通过 | `MQDH_HOME/capabilities/` | 用户显式激活/启用 |
| `project-imported` | 已由 CLI `add` 写入项目声明并由 CLI `lock` 生成锁 | 项目 + CLI | 用户显式在会话中使用 |
| `agent-enabled` | 当前会话/项目可见并可被模型请求 | 应用能力授权 | 每次调用仍走 CLI 权限与 DSH 审批 |

- 未安装时项目导入返回 `extension.not_installed`，UI 同时给出“先安装”入口。
- `agent-enabled` 默认关闭；启用是用户动作，可按全局、会话或项目收窄；撤销后能力立即从 `marqdo_find` 与 `marqdo_ecosystem capabilities` 消失。
- 模型不能安装、启用、修改来源或写锁；市场变更 API 只由 `/mqdh` 页面的显式用户操作调用。
- 卸载前做保守的项目引用检查；被引用时返回 `extension.project_referenced`，要求先移除依赖并重新锁，或由用户显式强制卸载。

## 4. 安装、项目导入与执行

```text
listed
  -> install（用户确认；下载/解包/摘要/路径/清单校验）
  -> installed（用户级能力存储，模型不可见）
  -> activate（选择版本；Tool 注册到当前 Runtime）
  -> enable（全局/会话/项目作用域，模型可见）
  -> project import（CLI add + 项目内副本；只有已安装才允许）
  -> CLI lock（唯一锁写入者）
  -> run/call（CLI 权限 + DSH 审批 + Observation 证据）
```

- 市场安装不修改项目；项目导入不绕过安装。
- 项目导入把已安装载荷复制到 `marqdo-vendor/<alias>`，因为 CLI 清单只接受项目相对 `path`；规范副本仍在用户级能力存储，项目副本只是 CLI 可解析的导入材料。
- 项目导入调用固定 argv `marqdo add <alias> --path ./marqdo-vendor/<alias> --json`；锁生成调用 `marqdo lock --json`。应用不写 `marqdo.yaml`/`marqdo.lock`。
- 运行证据绑定执行时的项目锁摘要；重新导入/重新锁后旧证据标记 `stale`，不会冒充当前依赖身份。
- 更新先安装新版本到独立目录，**不自动切换**已启用版本；用户显式选择后再激活。Tool 激活会重新注册到当前 Runtime。
- 能力启用是应用层可见性控制，不是 OS 隔离；实际执行仍由 CLI 的 mode/grants 与 DSH 审批决定。

## 5. 当前实现

- `GET /mqdh/api/market`：来源配置、最近索引、已安装能力、变更事件、当前项目状态。
- `POST /mqdh/api/market/refresh`：显式刷新所有来源；缓存按 TTL 与来源配置摘要失效；失败保留上次条目并标记来源 `stale`，离线时 Gitea 来源标记 `offline`。
- `POST /mqdh/api/market/install|activate|uninstall|enable|disable|import|lock`：均要求 `confirm: true`。
- `POST /mqdh/api/market/sources` / `sources/remove`：增删来源；有已安装能力的来源必须先卸载能力才能移除。
- `GET /mqdh/api/ecosystem/candidates`：Runtime 候选 + 市场 Tool 条目；不再遍历固定组件 id。
- `POST /mqdh/api/ecosystem/tool-install-release`：按市场 entry key 安装 Tool，写入能力存储。
- 页面打开、搜索、筛选、查看详情无下载/安装/执行副作用；刷新、安装、激活、启用、导入、锁、卸载只由按钮显式发起。

## 6. 证据与限制

真实证据见 [evidence/2026-11-29-market.md](evidence/2026-11-29-market.md)：官方 topic 发现 knowledge/lint/view、`marqdo-view` 安装/启用/撤销、目录 ext 安装、CLI `add`+`lock`+`sync --locked`、更新待激活、离线目录刷新与来源 `offline`。

未验证：真实浏览器/键盘/窄窗口/暗色主题回归；企业内网 Gitea 与真实代理下的市场刷新；签名校验只有展示，没有中央信任裁决或强制签名；构建脚本只在用户显式同意后执行，未做真实构建扩展验收。
