# marqdo-app

Marqdo 应用领域聚合：官方产品应用的治理、catalog、组合验收与发行协调。应用是产品消费者叶，不进入基础发行，也不被任何组件依赖。

本仓是 Marqdo 领域聚合仓库（`kind = "domain"`），只持有治理目录、领域 catalog、
`.gitmodules`、合同/示例与组合验收入口；**不承载生产实现**，也不复制子仓库源码。
唯一权威：Git tree gitlink（提交身份）+ 本仓 `.gitmodules`（子仓远端）+ 本仓
`components.toml`（职责与状态）。全局组件 ID 与父级以根仓库
[components.toml](https://github.com/cflmy/marqdo/blob/main/components.toml) 为准。

## 子组件

| 路径 | 全局 ID | kind | state | 权威仓库 |
| --- | --- | --- | --- | --- |
| `harness/` | app-harness | `app` | active | `marqdo-app-harness` |

## 入口

```sh
bash scripts/domain-acceptance.sh
```

`scripts/check-domain.py` 校验 catalog、`.gitmodules`、gitlink 与已检出子仓的固定提交；
领域组合/消费者验收由根仓库 `scripts/integration.sh` 使用显式 CLI/Bundle 制品执行，
本仓不自行下载或编译子组件。

## 公共源码与发行

内部 Gitea 是源码与合并权威；GitHub Actions 是唯一权威构建平台；公共源码投影仓
`marqdo-app`（GitHub 与 Gitee 同一公开提交）。公共仓由根唯一投影器生成，禁止在本仓或
公共仓手工维护第二套 catalog/版本表。发行 Tag 由组件 ID 映射为唯一前缀，制品由
GitHub Release 原始发布、Gitee 同字节镜像。

## 规范

仓库规范见 [REPOSITORY-CONVENTIONS](https://github.com/cflmy/marqdo/blob/main/docs/REPOSITORY-CONVENTIONS.md)；本仓 `AGENTS.md` 只写本仓边界。
