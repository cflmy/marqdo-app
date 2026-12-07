# 网络出口合同

本文件是 MQDH 自有出站请求的唯一规范。实现位于 `packages/marqdo/harness/src/network/`，由 Bootstrap、Distribution、Diagnostics 与 `mqdh network` 共同消费。运行时模块不再各自调用 `fetch`。

## 1. 用途闭集

`purpose` 只允许下列值；未知用途直接拒绝。

| purpose | 默认目标 | 触发 | 默认 |
| --- | --- | --- | --- |
| `release` | `https://marqdo.com/data/current.json` + GitHub Release（`https://github.com/cflmy/*`）+ 官方 Gitee/S3 同字节镜像（`gitee.com`、`s3.cflmy.cn`）；自定义企业源走配置的 `releaseAuthority` | 发现/下载组件 Release | 允许（仅权威源或已配置镜像） |
| `bootstrap` | 同上 | 首次启动解析候选 | 允许（仅权威源或已配置镜像） |
| `update` | 同上 | 应用发行清单/安装包 | 允许（仅权威源或已配置镜像） |
| `issue` | 配置的 Gitea API | 用户确认后提交 Issue | 允许（仅确认时） |
| `market` | 用户 `market.json` 中的来源 | 显式刷新/安装市场条目 | 公共 HTTPS 来源由用户配置显式声明；私网仍需 `allow_private`/`allow_loopback` |
| `model` | 用户配置的模型端点 | 出口探测/审计 | 仅显式 `allowed_hosts` |
| `knowledge-embedding` | 用户配置的端点 | 可选 | 仅显式 `allowed_hosts` |

模型 API 的实际传输仍由上游 DSH 的模型适配器负责；MQDH 的网络服务负责产品自有出口、策略展示与审计，不建立第二套模型传输。

默认禁止：遥测、反馈上传、第三方 CDN/字体/脚本、任意 URL、内网扫描。云端 metadata 地址（`169.254.169.254`、`fd00:ec2::254`、`100.100.100.200`）使用独立拒绝码。

`market` 的 URL 只来自用户拥有的 `MQDH_HOME/config/market.json`，模型不能提供来源或资产 URL。该用途允许配置中的公共 HTTPS 来源，因为来源列表本身是用户授权；私网/loopback 目标仍必须落在 `allow_private`/`allow_loopback`，DNS 解析后的私网地址同样拒绝。

## 2. 配置

默认值写在 `defaultNetworkConfig()`；用户配置为 `MQDH_HOME/config/network.json`（0600），未知键直接报错，避免拼写错误静默放宽策略。

```json
{
  "schema": "marqdo.mqdh.network",
  "schema_version": 1,
  "offline": false,
  "release_authority": "https://git.cflmy.cn",
  "issue_endpoint": "https://git.cflmy.cn/api/v1",
  "allowed_hosts": ["model.example:443"],
  "allow_loopback": ["127.0.0.1:8080"],
  "allow_private": ["gitea.internal:443"],
  "mirrors": { "release": "https://mirror.example/marqdo" },
  "proxy": { "http": null, "https": "http://proxy.example:3128", "no_proxy": ["git.cflmy.cn"] },
  "ca_file": "/etc/ssl/certs/ca-certificates.crt",
  "max_redirects": 3,
  "timeout_ms": 120000,
  "max_bytes": 536870912,
  "audit": true
}
```

环境变量覆盖：

- `MQDH_OFFLINE=1`、`MQDH_PROXY`、`HTTPS_PROXY`/`HTTP_PROXY`、`NO_PROXY`、`MQDH_CA_FILE`
- `MQDH_RELEASE_AUTHORITY`、`MQDH_ISSUE_ENDPOINT`（测试或企业镜像）
- `MQDH_RELEASE_PUBLIC_KEY`（发行清单签名公钥）

## 3. 校验顺序

`classifyUrl` 按固定顺序判定并返回稳定拒绝码：

1. 用途属于闭集，URL 可解析且不含 userinfo；
2. scheme 为 `https`，或 `http` 且 authority 在 `allow_loopback`/`allow_private` 中；
3. 离线模式只允许 loopback/已显式允许的本地目标；
4. metadata 地址默认拒绝；
5. 私有/loopback 解析结果必须有显式 authority 授权；
6. authority 属于该用途默认集合或 `allowed_hosts`。

实际连接前会用 `dns.lookup` 解析全部地址，任一地址为私有而未被 `allow_private`/`allow_loopback` 授权即拒绝；直连时连接固定到已验证地址，TLS `servername` 与 `Host` 仍使用原 authority，因此证书校验与主机名验证保持开启。代理路径固定 CONNECT 到已验证地址，再以原主机名做 TLS。

## 4. 请求行为

- 仅允许 `GET`/`HEAD` 自动跟随重定向；非 GET 重定向 fail-closed，避免重放提交。
- 每一跳重新 classify；最多 `max_redirects`（默认 3）。
- 响应大小、下载大小、声明长度三重上限；超限立即销毁连接。
- 超时覆盖连接建立与响应读取；调用方 `AbortSignal` 可取消。
- 下载先写同目录随机 `.part`（0600），校验 SHA-256 与大小后原子 rename；摘要不符删除临时文件。
- 证书校验不可关闭，没有 `--insecure`。仅 `ca_file` 可替换信任根。
- 镜像：仅当请求 authority 等于 `release_authority` 时按 purpose 改写；镜像必须先通过同一 classify。镜像不可用（网络错误/5xx）回退主源一次；摘要不符绝不回退。

## 5. 代理

支持 `http://` CONNECT 代理（HTTPS 目标经隧道；loopback HTTP 也可隧道）。`NO_PROXY` 支持 `*`、host、`.domain`、`host:port`。代理 URL 中的凭据只用于 `Proxy-Authorization`，不进入日志、审计或报告。`https://` 代理尚未实现，配置时返回 `proxy_unsupported_scheme`，不静默降级。

## 6. 审计

`MQDH_HOME/evidence/network/audit.jsonl`（0600，1 MiB 轮转一份）：

```json
{"at":"…","purpose":"release","method":"GET","authority":"git.cflmy.cn","status":200,"bytes":41099,"duration_ms":257,"mirror":false,"outcome":"ok","code":null}
```

不记录 URL 路径、查询串、请求头、响应体、token、代理凭据。写入失败只降级为无审计，不阻塞请求。`/mqdh` 与 `mqdh doctor --json` 展示最近记录。

## 7. 离线

`MQDH_OFFLINE=1` 时除 loopback/已配置本地镜像外全部拒绝；`mqdh network check` 返回 `offline_denied` 而不发请求。Bootstrap 的 `--offline <dir>` 在本地校验归档摘要、`SOURCE_SHA`、Bundle 与协议后安装，不访问网络；离线资产未验证同样拒绝。

## 8. 验收与边界

已由 `tests/network.test.ts` 覆盖：默认允许/拒绝、loopback HTTP、重定向到未授权 host、大小上限、超时、摘要不符、镜像选择、HTTPS CONNECT 代理 + 测试 CA、审计不含内容。

未验证/限制：

- 企业代理的 NTLM/Kerberos、`https://` 代理、SOCKS 代理未实现；
- 代理路径以 IP 发起 CONNECT，个别只接受主机名的代理会返回隧道拒绝；
- 模型传输由 DSH 负责，本服务只对 `model` 用途做 classify/探测与审计，不代理模型请求；
- 真实弱网/断网与大文件续传尚未作为独立门禁运行（下载中断走干净重试）。
