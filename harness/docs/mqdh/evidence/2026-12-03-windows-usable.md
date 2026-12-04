# Windows x86_64 可用实验版记录（2026-12-03）

Date: 2026-12-03.
性质：**experimental（维护者批准的受限实验分发），不是受支持发行。**
应用：Marqdo Harness（MQDH）`0.1.0-beta.1`
源码：`marqdo-app-harness` 提交 `0d3a9c4369a49244b3405998fa62ee851550cd88`；
DSH upstream `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`。
Release：https://github.com/cflmy/marqdo-app/releases

## 1. 本次目标与结果

上一版 Windows 实验包只能启动壳：`mqdh bootstrap` 需要从 CLI Release 发现
`marqdo-<version>-x86_64-pc-windows-msvc.tar.gz` 运行时资产，而 CLI 只有 Linux
正式发行。本版改为**应用自带离线运行时包**（`runtime-deps/`，组件构建产物），
首次启动在无网络时完成运行时安装，并在 Windows 上真实执行文稿：

```text
安装 -> mqdh bootstrap --json -> status=ready
  environment cli-3.0.0-rc.7-182a07c798ef
  source_sha 63562d8…, bundle sha256:4e47b0ff…
  platform x86_64-pc-windows-msvc
  smoke: 真实 check + call 阶乘(n=5) = 120
doctor --json -> runtime installed
```

## 2. 构建与打包（Windows 11 开发机）

```text
toolchain  Node v24.22.3、pnpm 11.28.5、MSVC 19.41 / VS 2022 17.11
build      pnpm install --frozen-lockfile --ignore-scripts
           pnpm run build            -> 10/10 gates PASS (337.44s)
tests      node --test .../windows-runtime|execution|platform|install-root
package    powershell -File scripts/package-windows.ps1 \
             -RuntimeDeps <runtime-deps>   # 内置 CLI Windows 运行时
```

离线运行时包：`marqdo-3.0.0-rc.7-x86_64-pc-windows-msvc.tar.gz`
（4,060,223 bytes，sha256 `182a07c7…`，源 `63562d8`，CLI + Worker + Bundle 0.3.0，
含 `RELEASE_INFO.json`/`SOURCE_SHA`）。

## 3. 归档与冷安装证据

| 项 | 值 |
| --- | --- |
| 应用归档 | `marqdo-harness-0.1.0-beta.1-x86_64-pc-windows-msvc.tar.gz` |
| 大小 / SHA256 | 688,136,852 bytes / `6bb1580c259563a6d791f9ae526ac3172463716e82a95d6c4b9507748cf58e34` |
| 分卷 | `*.tar.gz.part1`–`part4`；合并后摘要一致 |
| 冷安装 | `install.ps1` 用户级安装成功；`current.json` = `0.1.0-beta.1-0d3a9c4369a4` |
| 便携启动器 | 解压树 `mqdh.cmd --version` = `mqdh 0.1.0-beta.1` |
| bootstrap | `ready`；环境 `cli-3.0.0-rc.7-182a07c798ef`；`cli_path=marqdo.exe`、`worker_path=marqdo-provider-worker.exe`；smoke=120 |
| doctor | `overall=warn`（knowledge/view Tool 缺 Windows 归档）；runtime installed |
| dump-config | PASS（1371 行，mqdh profile 条目存在） |

## 4. 代码修复点

- 应用树存在 `runtime-deps/` 时 `scripts/mqdh.mjs` 自动设置
  `MQDH_BOOTSTRAP_OFFLINE`（显式环境变量优先）。
- 运行时安装使用平台化可执行名：Windows 为 `marqdo.exe` /
  `marqdo-provider-worker.exe`，并写入 `cli_path`/`worker_path`。
- 离线归档名解析支持 `pc-windows-msvc` target（原正则只接受 `unknown` 中缀）。
- 执行层文档路径包含判断改用 `path.relative`（Windows 分隔符下原
  `startsWith(root + '/')` 恒失败）。
- `package-windows.ps1` 增加 `-RuntimeDeps`：逐字节校验运行时归档摘要并写入
  `package-evidence.json` 的 `bundled_runtime`。

## 5. 明确边界

- 未签名；无原生 Windows CI lane；应用内 Windows 更新未验证。
- Knowledge/View Tool 无 Windows 归档，bootstrap 显式 `skipped`；工作台知识编译
  与 View 阅读能力暂不可用（locator 模式除外）。
- 真实模型 E2E、第二台干净 Windows 主机、浏览器工作台截图验收未执行。
- 不进入根推荐组合；Linux 平台正式预发布另行接受；扩展库仍为 planned，未随包分发。
- 发行边界按 marqdo#96/#102：只在 app-harness 本仓构建，未重编译 CLI/Worker/
  Stdlib/Ext，不触发根仓或其它组件构建。
