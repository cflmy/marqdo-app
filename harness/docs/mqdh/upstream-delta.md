# 上游修改清单（upstream-delta）

任何对上游 DSH 包的修改都记录在这里。新增的下游包不伪装成上游实现；产品特化优先通过 bundle patch 与公开 seam 完成。

| 路径 | 修改 | 原因 | 能否使用公开 seam | 测试 | 上游 Issue/PR | 移除条件 |
| --- | --- | --- | --- | --- | --- | --- |
| `.github/workflows/*`（上游发布/上传/桌面打包/Cloudflare/Pages） | 删除上游文件；仅新增下游自有的 `mqdh-linux-release.yml`、`mqdh-windows-release.yml`、`mqdh-macos-release.yml` | 防止误用官方发布凭证；Gitea 是下游源码/发行权威，GitHub Actions 只做本应用 CI/CD | 不需要 | 上游 workflow 不存在；仅本仓新增的三平台发布 workflow | 无（下游发布策略） | 上游发布机制被下游显式复用时重新评估 |
| `tsdown.config.ts`、`tsconfig.client.json` | 服务端产品包由 Node 原生执行，`@marqdo/mqdh-ui` 使用上游 Client 构建 | 产品浏览器插件通过现有动态模块加载器交付 | 使用同一个 `clientBundle` preset | `pnpm run build:artifacts`、`pnpm run build:check` | 无 | 上游自动识别非标准包组的构建类型时 |
| `apps/cli/package.json` | 增加 `@deepseek-ai/cordis-plugin-group` 运行时依赖 | app-boot 将其列为 peer；生产部署闭包需要它 | 上游依赖声明 | `pnpm install --frozen-lockfile`；部署 smoke | 可作为通用打包修复回馈 | 上游把该 peer 改为直接依赖 |
| `packages/marqdo/harness`、`packages/marqdo/bundle`、`scripts/mqdh.mjs`、`docs/mqdh` | 新增下游产品代码与文档 | Marqdo Harness 产品能力 | 新包，不改上游 | `scripts/ci.sh` | 无 | 不适用 |
| `packages/client/ui-sidebar/src/client/SidebarRoot.tsx` | 为导航行提供 `data-panel-entry` | MQDH 按稳定 ID 设置 Marqdo 选中态，侧栏继续负责交互和布局 | 复用原有组件及选中态 token | Chromium 整页核对浅深色与键盘导航 | 无 | 上游提供导航行样式入口时 |
| `packages/client/ui-settings-models/src/{types,index,client/index}.ts` | 新增默认开启的 `welcomeNotice` 配置项 | MQDH 桌面首次启动跳过上游 DSH Preview Notice，直接进入 DeepSeek 账号 / API Key 引导，不改动 DSH 默认行为 | 通过 bundle patch 的 `ui-settings-models.config.welcomeNotice: false` 注入 | `packages/client/ui-settings-models/tests/apply.client.spec.ts`、`packages/marqdo/harness/tests/bundle.test.ts` | 无 | 上游为 Preview Notice 提供内置配置开关时 |
| `packages/client/ui-settings-account/src/client/browser-login.ts` | 当预开 `about:blank` 窗口被 WebView 拦截时，收到 `authorizeUrl` 后以 `window.open(destination, '_blank', 'noopener,noreferrer')` 触发外链交接 | 让 Tauri 桌面壳的 `on_new_window` 能把 DeepSeek 官方授权页直接交给系统浏览器，同时保留复制链接回退 | 仍走浏览器标准 `window.open`，不引入自定义 IPC | `packages/client/ui-settings-account/tests/browser-login.client.spec.ts` | 无 | 上游在 `BrowserLogin` 内置桌面外链交接或允许直接打开 `authorizeUrl` 时 |
| `packages/client/ui-settings-account/src/client/{account-ui.ts,index.ts,AccountMenu.tsx}` | 为左下角 `settings.launcher` 入口增加可选单槽 `settings.launcher.brand`，未注册时完全保持原版头像/更多回退 | 让 MQDH 侧栏左下角统一展示官网 Marqdo 品牌与「账号与设置」，同时继续打开原有账号/设置面板并将真实头像保留在账号界面 | 通过既有 Slot 机制注入，不改动默认 DSH 呈现 | `packages/client/ui-settings-account/tests/account.client.spec.tsx` | 无 | 上游为侧栏账号入口提供品牌槽时 |
| `packages/boot/plugin-manager/src/index.ts`、`packages/host/plugin-inventory/src/{types,index}.ts`、`packages/client/ui-plugin-manager/src/client/{manager-store.ts,PluginManagerPage.tsx}` | 新增默认开启的 `allowPackageInstall` 服务端配置及只读能力边界投影 `packageInstallAvailable` | 恢复原版 DSH 插件页（浏览、搜索、详情与设计 token），同时沿用 MQDH 服务端禁止任意第三方包安装/移除的安全边界并如实呈现按钮可用状态 | 通过 bundle patch 的 `plugin-manager.config.allowPackageInstall: false` 注入，不改变默认 DSH 行为 | `packages/marqdo/harness/tests/bundle.test.ts`、`packages/boot/plugin-manager` 与 `ui-plugin-manager` 测试 | 无 | 上游为 `plugin-manager` 提供部署级只读/禁止包安装策略时 |

## 未修改但依赖的上游 seam

- `ctx.tools.register`：六个模型操作。
- `ctx.approval.request`：文稿执行与生态变更的一次性授权。
- `ctx.systemPrompt.section`：产品提示词段落。
- `ctx.webServer.register`：`/mqdh` 工作台与 JSON API。
- `sidebar.brand.mark`、`sidebar.brand.name`、`conversation.hero.brand.mark`、`settings.launcher.brand`、`sidebar.panellist` 和 `main` 槽：产品品牌与 Marqdo 工作台；「插件」页直接复用原版 `ui-plugin-manager`。
- `ctx.provide('mqdhRuntime')`：host 与 web 半部共享运行时。
- profile/bundle 的 `dsh.bundle.patch`：唯一产品组合入口。
