# ADR 0001：以 Tauri 2 作为 MQDH 唯一桌面封装

- 状态：Accepted（2026-12-03）
- 决策来源：[marqdo-app-harness#31](https://github.com/cflmy/marqdo-app/issues)，维护者批准
- 取代：此前恢复 Electron 独立桌面发行的要求（`apps/desktop` 上游壳不参与 MQDH 产品发行）

## 背景

MQDH 已有唯一 `/mqdh` 工作台和受控本地 Harness 服务，但普通用户仍只能通过
portable 归档、脚本或浏览器启动。此前方案尝试复用上游 Electron 壳并恢复其发行链路，
会形成第二套桌面产品工程，且与“一个工作台、一个产品版本、一套业务实现”的产品决策冲突。

## 决策

1. 使用 **Tauri 2** 作为唯一官方桌面封装，壳内只做窗口、启动/停止后端、受限导航、
   单实例、日志与系统安装封装。
2. 不复制 `/mqdh` 页面、不重写业务 API、不把 Harness 改成 Rust。
3. 后端复用既有 Node 生产树：安装包携带预构建树与匹配平台的 Node runtime，
   启动 `scripts/mqdh.mjs` 的既有服务。
4. 三平台主产物为 Linux `.deb`、Windows NSIS `.exe`、macOS `.dmg`；三平台由
   GitHub Actions 原生 runner 在同一候选并行构建；无原生 runner/凭据时如实标 BLOCKED。
5. 不恢复 DSH/Electron 桌面发行；上游 `apps/desktop` 代码可按上游同步策略保留，
   但不作为 MQDH 产品发行路径。
6. 更新保持“只提醒、不自动安装”；壳内不实现第二套 updater。
7. 复用现有 `mqdh-release.json` / `release-evidence.json`，以追加 `installers`
   字段扩展安装器事实，不建立第二套版本表或发布协议。

## 后果

- 安装包体积仍包含预构建 Node 树；后续可单独做生产依赖裁剪，但不改变安装器合同。
- Windows/macOS 真实交付依赖原生构建 agent 与签名/公证凭据；缺失时如实 BLOCKED。
- `src-tauri/` 属于 MQDH 应用仓；主仓只核验、接受和投影，不构建桌面应用。

## 被否决的替代方案

- 恢复 Electron 桌面发行：形成第二套产品工程与第二套发行路径，违背 #31。
- 把 `/mqdh` 重写为 Rust 业务服务：重写既有 Harness 业务，收益不足。
- 仅在 Linux 交叉编译 Windows/macOS 并宣称支持：不是真实目标平台验收，禁止。
