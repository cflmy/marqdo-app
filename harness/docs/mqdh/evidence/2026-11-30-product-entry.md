# 产品级 AI 可读入口证据（app-harness#15 P1）

Date: 2026-11-30. Branch: `codex/issue-15-product-entry`. Baseline: `2aab24cccf986141e0622d34391b9d012d8b9f98`（main）。

## 交付（P1/P2 的首个切片）

- 新增 `docs/mqdh/index.mq.md`：产品层唯一 AI 可读入口，包含上游隔离声明、定位与承担/不承担边界、架构地图与能力地图（每项指向权威文档 + 真实实现目录）、任务导航表（开发启动/Bootstrap/工作台/文稿执行/阅读桥/私人知识/生态/诊断/发行更新/上游同步 → 必读、实现位置、验证入口）、关键不变量（凭证 0600、默认出口、一次一授权、不复制 Marqdo 源码、`MQDH_HOME` 与安装树分离、上游修改登记）、真实验收入口（`pnpm run build`、`MQDH_TEST_INSTALL=1 ... scripts/ci.sh`、`node scripts/mqdh.mjs doctor --json`、tag 上 `scripts/package.sh`）、阅读顺序与“唯一现状是 STATUS.md”的权威性声明。
- `docs/mqdh/README.md` 顶部文档列表指向 `index.mq.md`，本入口不复制领域正文。
- `docs/mqdh/STATUS.md` 新增 S11（PASS（本仓）），记录入口存在、链接核对与文档 gate 基线不通过的边界。

## 真实性与边界

- 入口只导航，不复制 `docs/mqdh/` 领域正文；不新增 AI 专用语法/元数据。
- 未改上游文件：本次只新增/修改 `docs/mqdh/` 下游文档，不触发 `upstream-delta.md`；根 `README.md` 未改（其既有 downstream 段已指向 `docs/mqdh/`，本入口由该目录 README 指向）。
- 链接在提交前用脚本核对真实存在（39 个相对链接，0 个缺失）。
- 文档 gate：在本下游 fork 基线上运行 `pnpm run test:docs`（doc-quick）会失败，失败集合包含既有 `docs/mqdh/` 文档（缺双语 counterpart、单行段落格式等），并非本入口单独引入；完整 `pnpm run doc-sync` 因此保持 UNVERIFIED，不冒充 PASS。入口与证据文件已改为一行一段，减少新增 wrap 违例。
- 未运行完整文档 gate；`scripts/ci.sh` 不含文档 gate，组件 CI 结果以平台为准记录。
- `index.mq.md` 是导航级入口，不重复 STATUS 矩阵；STATUS 中 UNVERIFIED/PARTIAL 项保持原样。
