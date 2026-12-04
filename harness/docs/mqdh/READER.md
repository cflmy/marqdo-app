# 文稿与知识只读阅读：复用 Marqdo View

本文件是 MQDH 阅读桥的唯一实现合同。正文渲染、主题、公式、表格、代码、锚点、受限媒体与静态包格式由 `marqdo-view` 的公开 `export --embed` 合同负责；MQDH 只负责选中文稿、外部布局、导航、审批/运行/证据入口和同源服务。实现位于 `packages/marqdo/harness/src/reader/`。

## 1. 上游公开合同

View 候选（PR `marqdo-view#18`，`tools/view` 分支 `b1f92548`）提供：

```sh
marqdo view export <doc.mq.md|doc.md> --out <dir> --embed \
  --theme light|dark --anchor <heading-id> --expect-source-sha256 <raw-lower-hex>
```

`manifest.json` 的必核字段：

| 字段 | 要求 |
| --- | --- |
| `schema` / `schema_version` | `marqdo.view-export` / `1` |
| `mode` | `embedded` |
| `theme` | 与请求一致 |
| `executed` | 必须为 `false` |
| `requires` | `api_revision=1`、`analysis=3`、`observation=1`、`markdown_profile=marqdo.md.v1` |
| `producers.view.binary_sha256` | 等于已安装 View 可执行文件的 SHA-256 |
| `producers.cli.binary_sha256` | 等于当前 Runtime CLI 的 SHA-256（有值时） |
| `pages[0].source_sha256` | 等于所选源文件的原始 SHA-256 |
| `pages[0].source_status` | `static-ok` 或 `markdown-only` |
| `entry.href` / `entry.file` | 包内相对入口，通常 `index.html` 或 `index.html#<anchor>` |
| `entry.anchor` / `entry.heading_ids` | 与请求锚点一致；锚点必须在列表内 |
| `files[]` / `assets[]` | 包内相对路径与 SHA-256，不得包含 `.js`/脚本 |

`--embed` 包只含 `index.html`、`assets/`（CSS/字体/logo）与受限 `media/`；MQDH 不生成、不解析、不覆盖这些文件。

## 2. 桥接层

`ReaderService` 对每个请求：

1. 解析源：工作区文件经 `resolveDocument`（拒绝绝对路径、越界、符号链接）；知识源经 collection + relPath 校验，读取 `MQDH_HOME/knowledge/sources/<collection>/<rel>`。
2. 读取已安装 Tool 的 `record.json`，定位 `bin/marqdo-view` 并计算 SHA-256；读取当前 Runtime CLI SHA-256。
3. 缓存键 = `workspace root + 源相对路径 + 源摘要 + View 二进制摘要 + CLI 二进制摘要 + theme + anchor` 的 SHA-256。
4. 缓存未命中时固定 argv 执行 `marqdo view export ...`，`cwd` 为工作区或知识 source root；`MARQDO_TOOL_HOME` 指向当前 Runtime 的隔离 Tool home。
5. 校验 manifest、全部包文件摘要、入口文件、主题、锚点、源摘要与生产者摘要。
6. 原子移动到 `MQDH_HOME/reader/packages/<id>/`，元数据写在 `<id>.json`；缓存命中不重新导出。

失败码：`reader.view_missing`、`reader.cli_missing`、`reader.source_invalid`、`reader.source_changed`、`reader.anchor_missing`、`reader.export_failed`、`reader.manifest_invalid`、`reader.package_missing`、`reader.package_invalid`、`reader.knowledge_source_missing`。

## 3. 同源服务与隔离

- `POST /mqdh/api/reader/open`：显式 `confirm:true`；只做静态检查与本地导出，不执行文稿。
- `GET /mqdh/api/reader/source`：只读源文本，最多 256 KiB，不调用 View。
- `GET /mqdh/api/reader/status`：View/CLI 可用性、版本与二进制摘要。
- `GET /mqdh/api/reader/package/<id>/<path>`：只服务 manifest 列出的文件；拒绝越界、符号链接、未列出文件与超过 16 MiB 的单个文件。
- HTML 包响应发送 `Content-Security-Policy: default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`。
- 页面 iframe 固定 `sandbox="allow-same-origin"`，不开放脚本、表单或顶层导航；父页 CSP 只允许 `frame-src 'self'`。

## 4. 两处入口与降级

- **任务右侧文稿**：工作台“文稿阅读”页签输入工作区相对路径、主题与可选锚点；外层显示路径、View 版本/二进制摘要、manifest 摘要、源码切换与“运行记录”入口。运行、审批和证据仍走现有 `marqdo_program`/CLI 流程。
- **知识命中详情**：搜索结果“在 View 阅读”使用同一桥接层、同一 View 制品与同一 iframe；collection、relPath、anchor 由知识命中提供，普通 Markdown 显示 `markdown-only`。
- 缺 View / 缺 Runtime 时显示明确文字与恢复入口（生态中心安装 Tool）；源变更、锚点缺失、manifest/摘要不匹配均返回结构化错误，不回退到第二套渲染器或静默显示旧包。

## 5. 不做的部分

- 不复制 View CSS、不写第二套 Markdown/公式/表格渲染器、不读取 View 私有文件路径。
- 不把知识文本、外部链接或未知媒体当作可执行内容；不因阅读自动执行、安装或授权。
- 不在 MQDH 内定义新的 View manifest 方言；只消费 `marqdo.view-export` 的公开字段。
- 不把“View 包已生成”等同于“运行验收通过”；运行事实仍由 CLI Observation 1 与 MQDH 证据绑定。

## 6. 验收与限制

真实证据见 [evidence/2026-11-29-reader.md](evidence/2026-11-29-reader.md)：候选 View 二进制 `ab353d09…`、rc.6、真实工作区 `.mq.md` 与知识 `.md`，Playwright 验证主题、公式、表格/代码横向滚动、本地图片、锚点、源码切换、知识命中入口、0 外部请求、0 页面错误。

未验证：正式 View Release 尚未包含 `--embed`，发布后需用同资产复验；企业代理/离线安装组合；Windows/macOS 包路径；完整 screen-reader/像素级主题走查。
