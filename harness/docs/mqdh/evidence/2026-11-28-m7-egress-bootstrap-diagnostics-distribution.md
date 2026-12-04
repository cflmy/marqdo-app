# M7 网络、引导、诊断与发行验收证据（2026-11-28）

本轮实现四个后续设计工单：网络出口（#5）、首次启动（#3）、诊断（#4）与应用发行/更新（#2）。应用实现提交 `5f56c2345506ba65b7ec3603b9b1edc1b1a370c3`（基线 `9b6acf05` 之上）。归档由该提交的干净工作树构建；其后的提交只修改证据、CI gate 与发行清单的上游身份回退，不改变产品运行时。归档**没有被发布**，不能当作已发行制品。

## 身份

| 对象 | 值 |
| --- | --- |
| 应用提交 | `5f56c2345506ba65b7ec3603b9b1edc1b1a370c3` |
| 上游 DSH | `4b399c39a6d1479cd84ca591b4d7c88e24d38a96` |
| 平台 | `x86_64-unknown-linux-gnu`，glibc 2.43，Node v24.22.3 |
| 归档 | `marqdo-harness-0.1.0-x86_64-unknown-linux-gnu.tar.gz`，782,584,384 bytes，sha256 `9422b6d9fea83b0dec2f1b4cc8c8b2cf8681d498a61d22261d8f1c514d07a08e` |
| 内置 Node | v24.22.3，sha256 `a7ec1b37e6ff9d187e4198c5b6df9a4eb1c74dd31804fb3bac55cc4ceca1ac01` |
| 发行清单 | `mqdh-release.json`；`unsigned`（未配置官方签名密钥，未伪造） |
| 真实 CLI | v3.0.0-rc.6，source `63776735e924ade279cdf59d5c733dc24bfdabbb`，资产 sha256 `8dc0b006302e03c23451b8ea9f8a0fcdae8bf67c80c546bee2434bf69755bfe3` |
| Bundle | `sha256:db905508dde89763b9d43b47fc5d52c6a1d5445a91f3c86a550ced43e8aac9d7` |
| 默认 Tool | knowledge v0.1.0-beta.3；view v0.3.0 |

## 类型与测试

```sh
node --max-old-space-size=8192 node_modules/typescript/bin/tsc -p tsconfig.host.json
# exit 0（host aggregate，含 packages/marqdo/harness/src 与 tests）

MQDH_TEST_INSTALL=0 MARQDO_BIN=... \
  node --import tsx/esm --test packages/marqdo/harness/tests/*.test.ts
# tests 58, pass 56, fail 0, skipped 2（两个真实网络测试由 MQDH_TEST_INSTALL 选择）

MQDH_TEST_INSTALL=1 MARQDO_BIN=... \
  node --import tsx/esm --test --test-concurrency=1 \
    packages/marqdo/harness/tests/install.test.ts \
    packages/marqdo/harness/tests/bootstrap.test.ts
# tests 2, pass 2, fail 0
```

新增测试文件与覆盖：

| 文件 | 覆盖 |
| --- | --- |
| `tests/network.test.ts` | 默认允许/拒绝、loopback/private、metadata、offline、重定向、大小/超时、摘要、镜像、HTTPS CONNECT 代理 + 测试 CA、审计不含正文/查询 |
| `tests/release.test.ts` | manifest 解析/资产名/协议、Ed25519 签名与篡改、版本/通道/范围、兼容性 |
| `tests/platform.test.ts` | target triple、glibc 下限、真实平台探测 |
| `tests/diagnostics.test.ts` | 脱敏、去重计数、确认、token 私有、Issue/评论、附件 multipart/越界、离线队列、限额、删除/导出、无 token 不发请求 |
| `tests/updater.test.ts` | 签名校验、兼容、下载摘要、staged smoke、原子切换、回退、篡改拒绝、不可兼容拒绝 |
| `tests/bootstrap.test.ts` | 真实运行时/默认 Tool/真实 smoke/二次复用/doctor/repair |
| `tests/cli.test.ts` | 命令解析、版本/帮助、用法错误、doctor/report/network JSON、stdin token |

## 真实首次启动

```sh
MQDH_HOME=<clean> node scripts/mqdh.mjs bootstrap --json
# status=ready, runtime_channel=beta-fallback
# environment=cli-3.0.0-rc.6-8dc0b006302e
# source_sha=63776735e924ade279cdf59d5c733dc24bfdabbb
# bundle=sha256:db905508...
# smoke: check+call value=120, analysis digest sha256:bba12075...
# knowledge: mode=compiled, hits=3
# tools: knowledge=ok, view=ok
```

重复执行同一 home：`status=ready`，不重复下载/安装（第二次约 0.2 s）。Web 首次启动页通过 `POST /mqdh/api/bootstrap` 实测同一状态机；`GET /mqdh/api/network` 返回真实审计记录。

`mqdh doctor --json`（已安装 home）：`overall=ok`，platform/runtime/protocols/knowledge/network/bootstrap 全部 ok。

## 网络出口探测

```sh
MQDH_HOME=<clean> node scripts/mqdh.mjs network check --json
# release/update/issue/bootstrap: allowed, HTTP 200（git.cflmy.cn/api/v1/version）
# model/knowledge-embedding: not_configured（默认不配置）
```

## 归档与冷安装

```sh
MQDH_PACKAGE_WORK=<disk> bash scripts/package.sh
# archive 782,584,384 bytes, sha256 9422b6d9...
# cold extract → install.sh --prefix <clean> --no-path
# <prefix>/bin/mqdh --version      → mqdh 0.1.0（使用内置 runtime/node）
# mqdh doctor --json              → schema marqdo.mqdh.doctor
# mqdh --dump-config              → 含 mqdh-harness / mqdh-web
# package-evidence.json status=PASS
```

```sh
MQDH_GITEA_TOKEN=... node scripts/release.ts --version 0.1.0 \
  --source 5f56c234... --assets .ci
# dry-run: would create mqdh-v0.1.0 and upload 4 assets（未发布）
```

## 明确未验证

- 真实公网 Gitea 组织权限/token 的 Issue 提交与附件；测试使用本地 Gitea 替身。
- 官方 Ed25519 私钥/公钥托管与签名发行；本轮只验证测试密钥与 unsigned 披露。
- 已发布 Release 的 `update check/install/rollback`；本轮用本地发布服务器验证完整切换，未创建真实 tag/Release。
- macOS/Windows 构建与冷安装、第二台干净主机、低于 glibc 2.39、真实断网/弱网、企业代理与 `https://`/SOCKS 代理。
- 浏览器自动化（页面/API 已用真实 HTTP 验证）。
- 通知与对账（E09）、真实模型任务 A/B、View 结果绑定导出（P09）。

以上在 `docs/mqdh/STATUS.md` 保持 PARTIAL/UNVERIFIED，不改写为 PASS。
