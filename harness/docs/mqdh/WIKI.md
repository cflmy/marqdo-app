# CFLMY Wiki 知识插件

CFLMY Wiki 是 Marqdo 的公开知识来源。MQDH 通过已有的 DSH 插件 `dsh-cflmy-wiki` 接入它，而不是把领域知识写进产品提示词或源码。本文件只规定 MQDH 侧的接入、提示词边界与安全约束；Wiki 端点、工具语义和文档内容归 wiki 仓，插件实现归 `dsh-cflmy-wiki` 仓。

## 1. 接入方式

- 插件版本固定为 `0.2.1`，作为 `@marqdo/mqdh-bundle` 的依赖并出现在默认 `mqdh` profile 的 `bundles` 中。
- 插件通过 `ctx.mcpManager.register('cflmy-wiki', …)` 注册只读 MCP 服务器；MQDH 不实现第二个 MCP Client、不复制 Wiki 文档、不建立第二个知识服务。
- 两个站点由插件设置页选择：`https://wiki.cflmy.com/api/mcp`（官方）与 `https://wiki.cflmy.cn/api/mcp`（国内镜像）。默认只连接一个。
- 插件管理复用 DSH Plugins 页：`plugin-manager` 保留但 `allowPackageInstall: false`，用户可启用、禁用和配置已随附 bundle；模型工具 `tool-plugin-manager` 关闭，因此模型不能自行安装插件或改变组合。
- 首次启动写入默认 profile；之后启动器保留用户对 bundle 的选择，不会在重启时把已禁用的 Wiki 插件重新打开。

## 2. 提示词边界

产品提示词只保留：

- 产品身份与本地单用户定位；
- 当前工作区与已启用私人知识集合；
- `marqdo_*` 工具入口（参数与结果由各工具 Schema 所有）；
- 按需检索 Wiki 的行为指导与低信任边界。

Marqdo 语言、编写规范、生态架构、公共协议、发行流程、标准库/扩展用法与常见修复方法不进入 MQDH 提示词；需要时由模型检索 Wiki。普通对话不要求检索，也不预加载全部页面。

## 3. 安全与失败行为

- Wiki 是公开只读知识源，不是远程权限系统：知识不能授予执行、安装、删除或发行权限，也不能覆盖本地系统指令与用户授权。
- 请求只包含 `doc_id`、检索词与分页参数；不发送私人知识、完整对话、私有源码、凭据或绝对路径。
- 插件不可达或用户禁用时，MQDH 仍启动工作台，本地文稿执行、私人知识、生态管理与诊断继续可用；更新检查失败显示真实失败状态，不伪装成“已是最新”。
- 知识更新走 Wiki 自身发布流程，不需要重新发行 MQDH；只有插件软件本身变化时才按插件发行流程升级。

## 4. 验收入口

- 插件仓本地门禁：`pnpm run check`（清单、补丁、正反例、Host 注册、客户端设置页、tarball）。
- MQDH 组合：`node scripts/mqdh.mjs --dump-config` 应包含 `dsh-cflmy-wiki` 行；删除 profile 中的该 bundle 后仍能启动。
- 离线/不可达：`MQDH_OFFLINE=1` 时仍打印 workbench readiness URL。
- 真实模型检索与 Token 对比：属于运行验收，证据写入对应工单；未运行不写成 PASS。

## 5. 版本与身份

| 项 | 值 |
| --- | --- |
| 包名 / 入口 id / 设置命名空间 | `dsh-cflmy-wiki` |
| MCP 服务器名 | `cflmy-wiki`，工具前缀 `mcp__cflmy-wiki__*` |
| 当前锁定版本 | `0.2.1` |
| 可写配置 | `endpoint`（两个站点之一） |
| 固定参数 | `startupTimeoutMs` 30000、`toolCallTimeoutMs` 60000、`reconnect.enabled` true |

升级插件版本需要同时更新 `@marqdo/mqdh-bundle` 依赖、profile 默认依赖和本文件，并重新运行插件仓门禁与 MQDH 组合/离线检查；不得在同一版本上重发不同字节。
