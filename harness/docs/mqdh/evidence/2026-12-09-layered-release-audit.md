# M0 审计：分层发行、公共 npm 包与宿主启动现状（mqdh#64）

> 证据日期：2026-12-09。责任仓：`cflmy/marqdo-app-harness`。审计提交：`3648b1ff2d`（`origin/main`，产品版本 `3.1.0-beta.7`）。本文件只记录当时实际执行的只读检查与源码事实；未执行的检查明确标为 `UNVERIFIED`，未运行安装器或冷启动，不把公开文档描述当作运行证据。

## 1. 公共 npm 产品包

执行环境：Node `v24.22.3`、npm 随附版本、本机可访问 `registry.npmjs.org`。npm 缓存重定向到工作区，未使用维护者令牌，只做匿名读取。

```sh
npm view @cflmy/mqdh name version dist-tags bin engines --json
npm view @cflmy/mqdh@3.1.0-beta.5 --json
npm pack @cflmy/mqdh@3.1.0-beta.5 --dry-run --json
curl -o mqdh-3.1.0-beta.5.tgz https://registry.npmjs.org/@cflmy/mqdh/-/mqdh-3.1.0-beta.5.tgz
sha256sum mqdh-3.1.0-beta.5.tgz
tar -xOf mqdh-3.1.0-beta.5.tgz package/SOURCE_SHA
```

实际结果：

| 事实 | 值 |
| --- | --- |
| dist-tags | `latest = beta = 3.1.0-beta.5` |
| bin | `mqdh` → `bin/mqdh.mjs`（tarball 内存在） |
| engines | `node: ^24.22.3 || >=26.13.1` |
| dist.integrity | `sha512-z7O1DioW9oiI8pkivVPw0ln/k9V6Fp7tkcecpwqc6Rc18RgHh+5vnA/CTM1AUsYpHD6q8Y41hkfNlEcG7dsV9g==` |
| tarball | `https://registry.npmjs.org/@cflmy/mqdh/-/mqdh-3.1.0-beta.5.tgz` |
| tarball 大小 / SHA-256 | 18,282,629 B / `4031d89951d808b01cc5f7b128ac45666b5ef1f47ee66dc581773ab43426710b` |
| 解包大小 / 文件数 | 62,462,151 B / 5,480 |
| 包内 `SOURCE_SHA` | `06ac3ec5ccf6f30f9d38409e092e628694b6b2d8` |
| npm 签名 | registry 返回 2 个 `dist.signatures`（npm 托管签名，不能替代产品发布者身份） |

依赖闭包含原生/平台包（`sharp`、`koffi`、`node-pty`、`@vscode/ripgrep` 等），不是纯 JS 包；npm 用户按 npm 常规前置条件使用 Node/npm，桌面托管路径不能假设实时 registry 一定可用。

**真实缺口：** npm 轨道停在 `3.1.0-beta.5`（源 `06ac3ec5`），桌面发行已到 `3.1.0-beta.7`（源 `3648b1ff`）。两个入口当前不是同一产品版本、也不是同一源提交；本次整改必须在同一冻结提交上重新生成 npm tarball，或在发行记录中明确记录两条轨道尚未对齐，不能声称“同一产品、两种交付”已完成。

npm tarball 由本仓 `scripts/release/pack-mqdh-npm.mjs` 生成，默认包名可由 `--name` 指定（`--name @cflmy/mqdh`）；`scripts/release/verify-mqdh-npm.mjs` 做隔离冷装与 `--version`/`status`/`doctor`/`--dump-config` smoke。本次未重新运行打包，因为需要先完成 `pnpm install` 与完整构建。

## 2. 桌面宿主启动路径

现状（`origin/main`）：

| 位置 | 实际行为 |
| --- | --- |
| `src-tauri/src/main.rs` `resolve_runtime` | 依次尝试 `MQDH_TAURI_TREE`、编译期嵌入的 `MQDH_RUNTIME_DEPENDENCY`、安装包旁的 `mqdh-runtime.archive`；没有读取应用安装根的活动指针 |
| `src-tauri/src/runtime.rs` `ensure_runtime` | 把嵌入描述符声明的 app 层解到 `MQDH_HOME/runtime/mqdh-<app-sha>`，Node 层解到 `MQDH_HOME/runtime/node-<version>-<sha>`；成功后直接启动 |
| `packages/marqdo/harness/src/distribution/updater.ts` | 把新应用层安装到 `MQDH_INSTALL_ROOT/versions/<version>-<sha12>` 并原子写 `MQDH_INSTALL_ROOT/current.json`；`#smoke` 在没有随包 Node 时使用当前进程的 `process.execPath` |
| `packages/marqdo/harness/src/distribution/install-root.ts` | 安装根默认 `~/.local/opt/mqdh`（Windows `%LOCALAPPDATA%\MQDH`），与 `MQDH_HOME` 分离 |

因此，“更新器安装的新应用版本”和“桌面壳实际启动的版本”是两套状态：桌面壳只认嵌入描述符，普通应用更新不会在下次启动生效；`mqdh update rollback` 也不会改变桌面启动目标。这是本工单 M1/M2 的主要真实缺口。

**Node 身份：** 当前 Node 层身份（版本 + target + SHA-256 + URL）只存在于安装器编译期描述符中；`mqdh-release.json` 只有 `app.node`（兼容范围字符串）与单一 `asset`，没有独立 Node 资产身份。没有新宿主就无法改变 Node 层，普通应用更新不能表达“复用 Node”或“需要新 Node”的差异。

## 3. 发行、签名与镜像事实

| 设施 | 现状 | 结论 |
| --- | --- | --- |
| `mqdh-release.json` | `schema_version: 1`；单一 `asset`；`app.node` 为兼容范围；Ed25519 detached signature 可选 | 需要原地扩展角色（app/node/host）与关联身份；不新建第二份清单 |
| `release-evidence.json` | 记录源 SHA、构建身份、`installers` 摘要、`dependencies`（CLI SHA） | 可复用 |
| 运行时镜像 | `scripts/tauri/runtime-mirror-contract.mjs` 生成分层 inventory；`verify-runtime-mirrors.mjs` 逐字节验证 | 可复用 |
| 更新信任 | `updater.ts` 校验 manifest 签名/SHA/大小/平台/源 SHA；没有历史高水位与防重放状态 | 需要补高水位或明确记录该缺口 |
| 哈希/摘要 | 应用归档、Node 归档、安装器、manifest 各自有 SHA-256 | 已有，不新造 |
| 应用安装根指针 | `current.json` 只有 app 身份，没有 Node 身份，也没有组合事务 | 需要扩展为应用 + Node 组合，并让宿主读取 |

## 4. 文件与状态的唯一所有者（审计结论）

| 事实 | 当前唯一所有者 | 处理 |
| --- | --- | --- |
| 产品版本 | `packages/marqdo/harness/package.json` | 保留；宿主版本另行引入 |
| 应用发行清单 | `packages/marqdo/harness/src/release/manifest.ts` | 原地扩展角色 |
| 应用活动指针 | `packages/marqdo/harness/src/distribution/updater.ts` + `install-root.ts` | 扩展为 app+node 组合；宿主读取同一文件 |
| Node 层身份 | `scripts/tauri/runtime-mirror-contract.mjs` / 安装器描述符 | 提升为发行清单与活动指针中的一等身份 |
| 安装器描述符 | `src-tauri/runtime-dependency.json`（构建生成，不提交） | 降级为首次安装/恢复种子 |
| Marqdo 运行时 | `src/bootstrap` + `src/ecosystem` | 保留，不并入应用更新事务 |
| 公共推荐组合 | 根仓公开发行投影 | 保留，应用不建第二套 |

## 5. 复用 / 删除 / 新增清单

复用：

- `scripts/tauri/stage-runtime.mjs`、`stage-tree*.sh`、`runtime-dependency.mjs`、`runtime-mirror-contract.mjs`、`verify-runtime-budget.mjs`：分层归档与同字节镜像；
- `src-tauri/src/runtime.rs` 的下载、摘要、解包、路径预算、Node 层缓存与启动 smoke；
- `distribution/updater.ts` 的检查、签名、staging、原子指针、回退；
- `bootstrap/manager.ts` 的 Marqdo 运行时安装与 `install.lock`；
- `pack-mqdh-npm.mjs` + `verify-mqdh-npm.mjs`：npm 产品入口。

修改：

- 宿主启动优先级：活动组合 → 上一组合 → 嵌入种子/恢复；不把 `MQDH_INSTALL_ROOT` 的指针当作信任来源，必须校验路径边界、身份与完整性；
- 活动指针扩展为应用 + Node 组合，并由 TS 更新器与 Rust 宿主共同消费；
- `mqdh-release.json` 增加 `layers`（app/node）与可选 host installer 角色；
- 更新计划绑定精确摘要与基线，单次授权执行；跨应用/Node/生态的依赖由计划纳入；
- 文档与 CI 角色：应用发行不再默认重建宿主。

删除/降级：

- 桌面壳“只认嵌入描述符”的单一启动路径；
- 把 Node 版本写死在宿主编译期、普通应用发行必须重建安装器的隐含规则；
- 第二套“安装根 current”与“MQDH_HOME/runtime”启动状态并存的现状（保留旧路径仅作为一次迁移回退）。

不新增：第二套包管理器、第二套更新服务、第二套发行清单、第二套 Node 选择器。

## 6. 未执行项

| 检查 | 状态 |
| --- | --- |
| 真实干净桌面环境（无 Node/npm/Rust/CLI）冷启动 | `UNVERIFIED`（本机审计未运行安装器） |
| `@cflmy/mqdh` 精确版本冷装与工作台启动 | `UNVERIFIED`（本文件只读 registry/tarball；冷装留给发行验收） |
| Windows/macOS 原生安装与 Node 层复用 | `UNVERIFIED`（无原生 agent；由 GitHub Actions 独立目标记录） |
| 已发布 beta.7 安装器的远端更新回读 | `UNVERIFIED` |
| 签名密钥轮换、历史高水位/防重放 | 现有实现未覆盖，列为 M3 安全补齐项 |
