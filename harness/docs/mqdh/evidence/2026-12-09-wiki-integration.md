# CFLMY Wiki 插件接入与轻提示词证据（2026-12-09）

本文件记录 `mqdh#65` 在真实 MQDH profile 上接入 `dsh-cflmy-wiki@0.2.1`、精简产品提示词，以及插件离线/禁用行为的验证。未运行真实模型检索；该项保持 `UNVERIFIED`。

## 插件身份

| 项 | 值 |
| --- | --- |
| 包名 / 入口 id | `dsh-cflmy-wiki` |
| 版本 | `0.2.1` |
| npm integrity | `sha512-6tapCMSa85TQa1thWatD+GXiedQ6GFL8TO8bdjvWe3vH4ApoxtXu2kmw3UgcNeHruemeHBoUNqPA7eft+Oc98Q==` |
| 插件源码 | `cflmy/dsh-cflmy-wiki` `3328f53` |
| 插件仓门禁 | `CI=true pnpm run check`：24 tests PASS，tarball 9 files / 19,590 B |
| MCP 服务器名 | `cflmy-wiki`（工具前缀 `mcp__cflmy-wiki__*`） |
| 可写配置 | `endpoint`，只接受官方站或国内镜像 |

## MQDH 组合

- `packages/marqdo/bundle/package.json` 固定依赖 `dsh-cflmy-wiki: 0.2.1`。
- 默认 profile bundles 为 `dsh-base` → `dsh-web-app` → `dsh-cflmy-wiki` → `@marqdo/mqdh-bundle`。
- `scripts/mqdh.mjs` 把插件链接到 profile 的 `node_modules`，并保留已有 profile 的 bundle 选择；首次启动写入默认选择，之后不在每次启动时重新启用被用户关闭的插件。
- `node scripts/mqdh.mjs --dump-config`（临时 `MQDH_HOME`）输出包含：

```text
- id: dsh-cflmy-wiki
  name: dsh-cflmy-wiki
```

- 应用层归档 `build-app-only.sh` 包含 `node_modules/dsh-cflmy-wiki/{index.js,client.js,cordis.patch.yml,locale/*,icon.svg}`，因此打包后的应用可解析同一插件，不需要联网安装。

## 插件管理边界

- `plugin-manager` 保留，`allowPackageInstall: false`；`ui-plugin-manager` 保留，`registryProbeEnabled: false`。
- 模型工具 `tool-plugin-manager` 仍关闭：模型不能安装、移除或改写插件组合。
- 用户可在 DSH Plugins 页启用/禁用 `dsh-cflmy-wiki`、在插件设置页切换站点；这些操作复用既有机制，没有新增 MQDH 插件管理 API 或页面。
- 禁用验证：从 profile bundles 删除 `dsh-cflmy-wiki` 后再次运行 `--dump-config`，退出码 0，输出中该行数量为 0，profile 未被启动器改写回默认选择。

## 离线/不可达

以 `MQDH_OFFLINE=1`、默认启用 Wiki 插件启动：

```sh
MQDH_HOME=<temp> MQDH_OFFLINE=1 MQDH_SKIP_UPDATE_CHECK=1 \
  node scripts/mqdh.mjs --host 127.0.0.1 --port 0 --no-open
```

实际输出 workbench readiness URL（token 已脱敏）：

```text
dsh web: http://127.0.0.1:<port>/?token=<redacted>
```

插件网络不可达没有阻塞启动；本地工作台与产品命令继续可用。插件连接失败的真实 UI 状态未在浏览器中断言，属 `UNVERIFIED`。

## 提示词对比

对同一 `workspace=/tmp/workspace`、启用集合 `notes` 计算产品提示词字符长度：

| 版本 | 字符数 | 说明 |
| --- | --- | --- |
| 调整前 | 1,180 | 含工具长清单、生态规范、`.mq.md` 语义、Observation revision、知识边界 |
| 调整后 | 968 | 产品身份、运行时事实、工具入口、按需 Wiki 检索与低信任边界 |
| 变化 | −18.0% | 字符数减少；不是 tokenizer 级 token 统计 |

真实 token 数与代表性任务完成情况需要模型运行，未执行，保持 `UNVERIFIED`；没有用字符数冒充 token 结论。

## 未验证

| 项 | 状态 |
| --- | --- |
| 真实模型根据任务检索 Wiki 并正确使用结果 | `UNVERIFIED`：未运行真实模型会话 |
| 插件设置页在真实浏览器中切换站点 | `UNVERIFIED`：本证据只验证组合与离线启动 |
| 两站内容漂移与 `get_source.commit=local` 的差异 | 由插件仓 README 记录；本次未重新比对 |
| 私有数据不进入 Wiki 请求的抓包证明 | 插件只读合同与请求字段已审查；未做网络抓包 |
| Wiki 更新后无需重发 MQDH | 设计属性；需在下次 Wiki 内容更新时做一次真实回读 |

## 边界

不复制 Wiki 内容到 MQDH，不新增第二套 MCP Client/知识服务/插件管理；插件不可达或禁用不阻塞启动；知识不能授予执行或发行权限。
