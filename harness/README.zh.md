# DeepSeek Harness

[English](README.md) | 中文

DeepSeek Harness（`dsh`）是由 [DeepSeek AI](https://deepseek.com) 开发的开源 agent harness（智能体框架）。

它构建于**一切皆插件**的架构之上，由 [Cordis](https://github.com/cordiverse/cordis) 驱动，其设计参见论文 [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512)。

文档：[https://deepseek-harness.github.io/deepseek-harness/](https://deepseek-harness.github.io/deepseek-harness/)

## Marqdo Harness（下游）

本仓库是 DeepSeek Harness 的 **Marqdo Harness（MQDH）** 下游分支，是 Marqdo 生态的官方单用户应用：安装并校验 Marqdo 运行时，通过公开 CLI 合同执行 `.mq.md` 文稿，维护私人本地知识库，并保留可复用的运行证据。

保留上游历史、MIT 许可与第三方声明。`origin` 为 `https://github.com/cflmy/marqdo-app/blob/main/harness/.git`，`upstream` 为 Gitea DSH 镜像。产品文档位于 `docs/mqdh/`（ARCHITECTURE、STATUS、UPSTREAM、upstream-delta）。

在 checkout 中执行 `pnpm install && pnpm run build` 后，用 `node scripts/mqdh.mjs` 启动；`/mqdh` 工作台与 DSH 客户端共用同一 loopback listener。应用不携带 Marqdo CLI、stdlib、扩展或工具实现，它们由受信任 Gitea Release 安装到应用专属 home。

产品命令（其余参数转发给 DSH 启动器）：

```sh
node scripts/mqdh.mjs --version
node scripts/mqdh.mjs bootstrap --json      # first-run runtime + default Tools + real smoke
node scripts/mqdh.mjs doctor --json         # platform, disk, runtime, protocols, network, last error
node scripts/mqdh.mjs repair --json         # rebuild staging/index/bootstrap state only
node scripts/mqdh.mjs report list           # local redacted diagnostics; submit only with --confirm
node scripts/mqdh.mjs update check --json   # application release channel
node scripts/mqdh.mjs network check --json  # controlled egress probes per purpose
```

`scripts/package.sh` 生成用户级安装树（内置 Node 与 `install.sh`），与 `MQDH_HOME` 分离。发行、引导、网络、诊断与发布的详细合同位于 `docs/mqdh/`（DISTRIBUTION/BOOTSTRAP/NETWORK/DIAGNOSTICS/RELEASING）。

## 开发者预览

DeepSeek Harness 处于 _开发者预览_ 阶段，正在快速迭代。**未来将出现破坏兼容性的变更。**

运行本项目前，请阅读[安全说明](SAFETY.zh.md)。

<a id="run"></a>

## 运行

### 通过 `npm` 运行

安装 `Node.js`，然后运行：

```sh
npx @deepseek-ai/dsh web
```

该命令默认会在 `http://127.0.0.1:3080` 启动 Web UI，本机启动时还会用默认浏览器打开页面。通过 SSH 启动时只打印宿主机 URL，因为本地转发地址由 SSH 客户端或编辑器持有。传入 `--no-open` 可仅运行服务器而不打开浏览器。详见 [Web UI 指南](docs/user/guide/index.zh.md)。

<a id="run-from-source"></a>

### 从源码运行

如需从仓库源码运行：

```sh
git clone https://github.com/deepseek-ai/deepseek-harness.git
cd deepseek-harness
pnpm install
pnpm run build
pnpm dsh web
```

`pnpm run build` 会准备仓库产物。`pnpm dsh web` 会直接使用这些已构建产物，不会重新构建。

## 社区与支持

- 通过 [GitHub Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions) 提交反馈或 bug 报告。
- 为你的插件仓库添加 [`dsh-plugin`](https://github.com/topics/dsh-plugin) 话题，便于被发现。
- 欢迎加入 DeepSeek Harness 企微群！扫描下方二维码填写入群问卷，小助手会定期发送入群邀请。

<table>
  <thead>
    <tr>
      <th align="center">入群问卷</th>
      <th align="center">微信公众号</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center"><a href="https://trtgsjkv6r.feishu.cn/share/base/form/shrcnIt5twSVdLGD52KJBckGCgg"><img src="https://cdn.deepseek.com/harness/readme/community-wecom-survey.png" alt="DeepSeek Harness 入群问卷二维码" width="180" height="180"></a></td>
      <td align="center"><img src="https://cdn.deepseek.com/harness/readme/community-wechat-official-account.png" alt="DeepSeek Harness 团队微信公众号二维码" width="180" height="180"></td>
    </tr>
  </tbody>
</table>

## 参与贡献

参见 [CONTRIBUTING.md](CONTRIBUTING.zh.md)。

## 开发

请先阅读[开发指南](docs/development.zh.md)与[架构文档](docs/architecture.zh.md)。

`pnpm run dev:web` 会在一个终端里完成构建、启动，并在源码修改时重建 client bundle；`make help` 列出 Web 与 Desktop 对应的 Make target。完整表格见开发指南的「应用命令」一节。

面向 agent：请遵循 [AGENTS.md](AGENTS.md)。

## 引用

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## 许可证

[MIT](LICENSE)

第三方依赖及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
