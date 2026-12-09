# 当前 CLI 协议身份适配与桌面 smoke 证据（2026-12-09）

本文件记录 `mqdh#64` 在正式发行构建中发现并修复的公共协议身份不一致：MQDH 仍按 Analysis revision 3 / Observation revision 1 校验，而当前 CLI `3.1.1-beta.2` 已按协议收敛规则发布稳定身份 `marqdo.analysis` / `marqdo.observation`（无 `schema_version`）。没有这次修复，GitHub Actions 的三平台安装器 smoke 会在 bootstrap 阶段失败。

## 失败事实

首次 `mqdh-v3.1.0-beta.8` 发行 run `48316557248`：

- Linux/Windows 在 `Build the native installer` 失败；
- bootstrap 报 `release does not implement Analysis 3 / Observation 1`；
- 发布 job 因无资产在 `Verify frozen assets` 失败，未创建 tag/Release。

CLI `3.1.1-beta.2` 的 `RELEASE_INFO.json`：

```json
"protocols": {
  "analysis": "marqdo.analysis",
  "observation": "marqdo.observation",
  "diagnostic": "marqdo.diagnostic",
  "environment": "marqdo.environment",
  "tool": "marqdo.cli-tool"
}
```

Analysis 输出同时移除了 `schema_version`；Observation JSONL 与快照也移除了 envelope 的 `schema_version`。结构字段本身未变。

## 修复

| 位置 | 修改 |
| --- | --- |
| `src/execution/analysis.ts` | 只接受 `schema: "marqdo.analysis"`；带 `schema_version` 的旧输出明确拒绝并提示用当前 CLI 重新生成 |
| `src/core/observation.ts` | 事件与快照只接受 `schema: "marqdo.observation"`；带 `schema_version` 的旧输出明确拒绝 |
| `src/ecosystem/manager.ts` | 校验 `protocols.analysis === "marqdo.analysis"`、`protocols.observation === "marqdo.observation"` |
| `src/release/manifest.ts`、`scripts/release-manifest.ts` | 应用发行清单的 `compatibility.protocols` 改为当前稳定身份（`schema_version` 仍为 1，表示该清单自身的容器版本） |
| `src/knowledge/manager.ts`、`src/knowledge/project.ts` | Knowledge Tool 不再按 `api_revision/analysis: 3` 判断；读取 `requires.protocols["marqdo.analysis"].features` 是否包含 `marqdo.analysis.document_ast` |
| `src/reader/contract.ts` | View embed 清单改为要求 `requires.protocols` 包含 `marqdo.cli-tool`、`marqdo.analysis`、`marqdo.observation` |
| `scripts/ci.sh` | 组件 CI 固定 CLI `3.1.1-beta.2`（sha256 `8d1f9034…`）与 Std Bundle `3.1.1-beta.1`（sha256 `e0d9de41…`） |

## 验证

- 用当前 CLI 运行全量下游测试：143 项，136 PASS，7 skip，0 FAIL。
- `pnpm run typecheck`：5/5 PASS。
- 重建应用层与 Node 层，运行 `mqdh-desktop --smoke`（本地 Linux，临时 `MQDH_HOME` / `MQDH_INSTALL_ROOT`）：

```text
mqdh-desktop-smoke: [bootstrap] 正在准备 Marqdo CLI、Worker 与标准库…
mqdh-desktop-smoke: [bootstrap] 正在准备默认工具…
mqdh-desktop-smoke: [bootstrap] 正在检查 Marqdo 运行环境…
mqdh-desktop-smoke: [launch] 正在启动并打开工作台…
mqdh-desktop-smoke: ready origin=http://127.0.0.1:<port>
```

- `mqdh-desktop.log` 记录 `runtime: ready (layered)` 与 `smoke: runtime module probe (koffi ESM/CJS) OK`。
- bootstrap 安装当前 CLI `3.1.1-beta.2`、Knowledge/View Tool `3.1.1-beta.1`，`smoke-knowledge` 通过（否则 bootstrap 仍以 exit 1 失败）。

## 仍未覆盖

| 项 | 状态 |
| --- | --- |
| `src/dev/scaffold.ts` / `inspect.ts` 仍生成/检查旧的 `requires.{api_revision, analysis, observation}` 结构 | `UNVERIFIED` 后续工单：开发脚手架尚未切到当前 `requires.protocols` 能力声明 |
| 三平台 GitHub Actions 重建 | 修复后重新派发；结果以新 run 记录 |
| Windows/macOS 原生 bootstrap 与知识 smoke | 以新 run 为准，未运行前保持 `UNVERIFIED` |
| 真实模型使用当前协议 | 未运行 |

## 发行影响

beta.8 尚未创建 tag/Release（首次 run 在发布前失败），因此修复后可继续使用同一版本号重新构建；不移动任何已发布字节。旧 beta.7 清单与旧 CLI 输出不再被当前校验器接受，需使用当前 CLI/当前宿主。
