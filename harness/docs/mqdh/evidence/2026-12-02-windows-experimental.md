# Windows x86_64 实验性分发记录（2026-12-02）

Date: 2026-12-02.
性质：**experimental（维护者批准的受限实验分发），不是受支持发行。**
应用：Marqdo Harness（MQDH）`0.1.0-beta.1`
源码：`marqdo-app-harness` 提交 `6b970439f52eb1a956fb70a4207f33048ef064c5`；
DSH upstream `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`。
Release：https://github.com/cflmy/marqdo-app/releases

## 1. 为什么单独记录

官方 MQDH 发行渠道与平台矩阵此前只有 Linux x86_64；Windows 为 `UNVERIFIED`。
按 marqdo#90 的 Windows 独立交付任务，本记录给出**首个可下载的 Windows 实验包**
及其真实本机证据。它不改变 supported 平台声明、不进入 `mqdh-v<version>` 应用更新
渠道，根仓也不把它纳入推荐组合；正式支持仍需原生 Windows CI lane、签名与更多验收。

## 2. 构建（Windows 11 开发机，真实执行）

```text
OS/CPU     Windows 11 10.0.22631, x86_64
toolchain  Node v24.22.3（内置到归档）、pnpm 11.28.5、MSVC 19.41 / VS 2022 17.11
source     app-harness 6b970439f52eb1a956fb70a4207f33048ef064c5
build      pnpm install --frozen-lockfile --ignore-scripts
           pnpm run build            -> 10/10 gates PASS (746.63s)
tests      node --test packages/marqdo/harness/tests/{platform,release,install-root}.test.ts
                                      -> 10 passed / 0 failed
package    powershell -File scripts/package-windows.ps1
           （生产依赖 hoisted、去链接农场、内置 Node、生成本地安装器）
```

## 3. 冷安装验证（从归档解压，不依赖源码/构建目录）

```text
tar -xzf marqdo-harness-0.1.0-beta.1-x86_64-pc-windows-msvc.tar.gz
powershell -File install.ps1 -Prefix <clean-prefix> -NoPath -NoShortcut
  -> installed Marqdo Harness 0.1.0-beta.1 (0.1.0-beta.1-6b970439f52e)
<prefix>\bin\mqdh.cmd --version              -> mqdh 0.1.0-beta.1
<prefix>\bin\mqdh.cmd doctor --json          -> schema=marqdo.mqdh.doctor,
                                                platform.target=x86_64-pc-windows-msvc,
                                                supported=true, node=v24.22.3,
                                                install_root=<prefix>
<prefix>\bin\mqdh.cmd --dump-config          -> PASS（1371 行，mqdh profile 条目存在）
便携树 mqdh.cmd --version                    -> PASS
```

`install.ps1` 生成 `current.json` 版本指针与 `bin\mqdh.cmd`；本机还验证了
Windows 目录联接（junction）替代符号链接创建 MQDH profile 链接，从而在不启用
Developer Mode 的普通账户下可启动 `mqdh` 与工作台。

## 4. 归档与资产身份

| 项 | 值 |
| --- | --- |
| 文件 | `marqdo-harness-0.1.0-beta.1-x86_64-pc-windows-msvc.tar.gz` |
| 大小 / SHA256 | 684,093,946 bytes / `c647e13e5e4658facbc9c064c41b4b845fdf78121be38f786f8dfddb9da9bb9d` |
| 内置 Node | v24.22.3，sha256 `86fc4785…` |
| 发布清单 | `mqdh-release.json`：target `x86_64-pc-windows-msvc`、os `windows`、`min_glibc=null` |
| 发布证据 | `release-evidence.json`、`package-evidence.json`（本 Release 资产） |
| 签名 | `unsigned`（明确披露，不做假签名） |

## 5. 明确边界

- 未签名、无 OS 安装包签名/公证；SHA256 仅证明完整性。
- 尚无原生 Windows CI lane；构建与冷安装证据来自维护者开发机。
- 应用内 Windows 自动更新未验证；更新方式为手动下载并运行 `install.ps1`。
- 真实模型服务 E2E、第二台干净 Windows 主机、workbench 浏览器截图验收未执行。
- macOS/Linux aarch64 未包含；运行时不随包内置，由 `mqdh bootstrap` 从官方
  Marqdo Release 安装（CLI `v3.0.0-rc.7` 系列）。
- 不支持删除/重写已发布资产；后续版本使用新的不可变 tag。

## 6. 跟踪

- Windows 支持与后续平台工作：marqdo-app-harness#2、marqdo#90（M6）。
- 根仓接受/推荐：本次不进入推荐投影；由根仓按范围政策另行接受。
