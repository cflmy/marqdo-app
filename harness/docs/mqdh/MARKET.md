# 扩展市场与用户级能力合同

本文件是 MQDH 市场的唯一实现合同。市场是来源聚合视图；项目依赖仍由 CLI 唯一负责。实现位于 `packages/marqdo/harness/src/market/`，页面与 API 位于 `src/web/`。

## 1. 目标与非目标

目标：动态发现 Ext/Tool；用户可配置 Gitea、自建 Gitea、本地/离线目录；安装到用户级能力存储；按全局/会话/项目启用或撤销；项目导入只在已安装后允许；来源隔离、变更探测、离线与审计。

非目标：中心化市场服务、账号体系、第二套包管理器/锁/解析器、复制 Extension manifest 解析、把安装当执行授权、模型自行安装/启用/改锁。

## 2. 来源配置

`MQDH_HOME/config/market.json`（0600）是唯一来源声明。缺失时默认一个 `official` 来源，base 取网络配置的发行源，topics 为 `["marqdo-ext","marqdo-tool"]`，owner 为权威 owner。

```json
{
  "schema": "marqdo.mqdh.market",
  "schema_version": 1,
  "sources": [
    { "id": "official", "kind": "gitea", "base": "https://git.cflmy.cn", "owners": ["cflmy"], "topics": ["marqdo-ext", "marqdo-tool"] },
    { "id": "team", "kind": "gitea", "base": "https://gitea.internal", "owners": ["platform"], "repositories": [] },
    { "id": "local", "kind": "directory", "path": "/srv/marqdo-market" }
  ],
  "cache_ttl_ms": 300000,
  "offline": false
}
```

- `id` 匹配 `^[a-z][a-z0-9-]{0,31}$`，全局唯一；来源决定能力身份的一部分。
- Gitea 来源至少配置 `owners`、`topics`、`repositories` 之一；topic 通过 Gitea `repos/search?q=<topic>&topic=true` 动态发现仓库，再按 owner 过滤。
- `directory` 来源必须有绝对 `path`，读取 `<path>/index.json` 与相对资产；离线可用。
- `default_kind` 只用于没有 `marqdo-ext`/`marqdo-tool` topic 的显式仓库，可选 `ext`/`tool`。
- 未知键、重复 id、目录来源与仓库字段混用都 fail-closed。
- 每次刷新重新读取配置；新增/删除来源不需要重启。删除来源前必须卸载该来源的已安装能力（`market.source_in_use`）。

## 3. 发现与索引

### 3.1 Gitea

- 仓库 topic 含 `marqdo-tool` 或 `marqdo-ext` 决定条目 kind；同时含两者且没有 `default_kind` 时跳过并记录 warning。
- 每个仓库按版本降序检查 Release（最多 30），选择第一个满足当前平台 `.tar.gz` 资产的 Release；资产 URL 必须位于该来源 base 下。
- 摘要求自 `<asset>.sha256` 或 `release-evidence.json` 的 `assets[].sha256`；没有摘要的 Release 不进入市场。
- source SHA 取自 `target_commitish`（40 位十六进制）或 `release-evidence.json.source_sha`。
- Tool 条目没有 `market-entry.json` 时，从仓库名派生命令（`marqdo-view` → `view`）并生成最小 display manifest；安装时仍以归档内 `tool.json` 为准。
- 可选资产 `market-entry.json`/`marqdo-market.json` 提供 `kind/id/name/summary/description/version/publisher/source_sha/manifest/signature/known_limitations/risk`；`manifest` 字段与第 3.3 节一致。

### 3.2 目录

```json
{
  "schema": "marqdo.mqdh.market.directory",
  "schema_version": 1,
  "entries": [
    {
      "kind": "ext",
      "id": "quantum",
      "name": "Quantum",
      "summary": "quantum circuits",
      "version": "0.1.0",
      "asset": { "name": "quantum-0.1.0.tar.gz", "path": "quantum-0.1.0.tar.gz", "sha256": "…", "size": 1234 },
      "manifest": { "capabilities": ["quantum"], "permissions": ["read:data"], "effects": ["pure"] }
    }
  ]
}
```

- `asset.path` 必须是来源目录内的普通文件；符号链接、越界、大小/摘要不符拒绝。
- 未声明 `sha256`/`size` 时刷新阶段计算并写入投影；声明时必须匹配。
- 目录条目与在线条目拥有同一 `source:kind:id`、版本、摘要与安装/启用路径。

### 3.3 条目 manifest 字段

```json
{
  "mechanisms": ["plugin"],
  "tools": ["view"],
  "skills": [],
  "capabilities": ["demo.run"],
  "permissions": ["read:data"],
  "effects": ["filesystem.read"],
  "dependencies": [{ "id": "std-data", "version": ">=1" }],
  "min_cli": "3.0.0-rc.6",
  "min_protocol": "analysis:3,observation:1",
  "build": { "required": true, "command": ["npm", "run", "build"], "instructions": "needs Node" }
}
```

Display-only；权威 extension/tool 清单仍由归档内的公开 manifest 与 CLI 校验。`build` 只在用户显式 `allow_build` 时执行固定 argv，不通过 shell，超时/输出有界；未同意时仅解包并标记未就绪。

### 3.4 索引、缓存与变更

- 索引文件 `MQDH_HOME/market/index.json`，包含 `config_digest`、来源状态与条目。它是可重建投影，不作为身份权威。
- 非强制刷新在 `cache_ttl_ms` 内且来源配置摘要未变时复用缓存；显式刷新强制访问来源。
- 比较 `(source,kind,id)` 的版本与摘要：新增 `new`、变化 `changed`、来源成功刷新后消失 `stale`。
- 来源刷新失败保留上次条目，来源状态 `stale`；离线时 Gitea 来源 `offline`，目录来源仍为 `ok`。
- 变更追加到 `MQDH_HOME/market/events.jsonl`（`market.changed`）；不静默替换已安装能力。

## 4. 用户级能力存储

```text
MQDH_HOME/capabilities/
├── index.json            # 权威：版本、激活摘要、启用作用域、导入记录
├── audit.jsonl           # install/activate/enable/disable/uninstall/import/lock/build
├── store/<source>-<kind>-<id>/<version>-<sha12>/
└── staging/              # 未完成安装，失败清理
```

- 一个能力记录以 `source:kind:id` 为 key，保留多个已安装版本；`active` 指向当前摘要。
- 首次安装激活该版本；后续版本安装到独立目录，`active` 不自动改变。返回 `pending_activation: true`，用户显式 `activate` 后才切换。
- Tool 安装/激活调用当前 Runtime 的 `marqdo tool install <tool.json>`，写入隔离 Tool home；卸载/切换调用 `tool remove`。应用不维护第二套 Tool registry。
- 启用作用域：`global`、`session:<id>`、`project:<sha256(workspace)>`；默认没有任何作用域。
- 可见性要求：已激活、构建满足、Tool 已注册、至少一个作用域匹配当前会话/项目。`marqdo_find` 与 `marqdo_ecosystem capabilities` 使用同一投影。
- 模型工具没有安装、激活、启用、来源编辑或锁写入动作。

## 5. 项目导入与锁

- 只有 `installed` 且已激活的 `ext` 才能导入；否则 `extension.not_installed`/`extension.import_unsupported`。
- CLI 清单只接受项目相对 `path`，因此导入先把载荷复制到项目 `marqdo-vendor/<alias>`（拒绝链接/越界/超限），再执行固定 argv `marqdo add <alias> --path ./marqdo-vendor/<alias> --json`。
- 应用不写 `marqdo.yaml` 或 `marqdo.lock`；锁由显式 `POST /market/lock` 调用 `marqdo lock --json` 生成。
- 项目导入记录保留规范载荷绝对路径与项目相对路径；卸载做保守字面引用检查，命中 `marqdo.yaml`/`marqdo.lock` 时拒绝，除非用户强制。
- 激活新版本不会静默更新项目副本；需要重新导入/重新锁。运行证据绑定执行时的 `marqdo.lock` 摘要，重新锁后旧证据标记 `stale`。

## 6. 网络、完整性与审计

- 所有来源与资产请求走 `EgressClient` 的 `market` purpose。市场 URL 只来自用户配置，模型不能提供 URL；公共 HTTPS 来源由配置显式列出，私网/loopback 仍需 `allow_private`/`allow_loopback`。
- 下载强制 SHA-256 与声明大小；解包复用 `extractTarGz` 的链接/特殊文件/越界/大小写/NFC/大小限制。
- 签名可选展示；没有签名标记 `unsigned`，不因来源标签阻止安装。完整性失败必须拒绝。
- 安装/激活/启用/撤销/导入/锁/卸载/构建写本地审计，不含私人内容。

## 7. API 与页面

| 方法与路径 | 作用 |
| --- | --- |
| `GET /mqdh/api/market` | 配置、索引、能力、事件、项目状态 |
| `POST /mqdh/api/market/refresh` | 显式刷新（`confirm:true`） |
| `POST /mqdh/api/market/install` | `key` + 可选 `allow_build` |
| `POST /mqdh/api/market/activate` | `key` + 可选 `sha256` |
| `POST /mqdh/api/market/uninstall` | `key` + 可选 `force` |
| `POST /mqdh/api/market/enable` / `disable` | `key` + `scope`（`global`/`session`/`project`） |
| `POST /mqdh/api/market/import` | `key` + 可选 `alias` |
| `POST /mqdh/api/market/lock` | 由 CLI 生成项目锁 |
| `POST /mqdh/api/market/sources` / `sources/remove` | 增删来源 |
| `GET /mqdh/api/market/events` | 最近变更事件 |

页面在生态中心 Ext 组提供“市场 / 已安装 / 当前项目”三段视图；搜索、来源/类型筛选、详情、安装、激活、启用、导入、锁、卸载均无隐式副作用。窄窗口、键盘焦点、明暗主题使用 DSH 现有控件与本地 CSS，不引入外部字体/脚本/CDN。

## 8. 验收与限制

见 [STATUS.md](STATUS.md) 的 CAT-05–CAT-09 与 [evidence/2026-11-29-market.md](evidence/2026-11-29-market.md)。未验证：真实浏览器回归、企业内网/代理、签名强制、真实构建扩展、Windows/macOS 路径与打包。
