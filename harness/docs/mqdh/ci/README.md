# MQDH CI/CD

**现行权威：GitHub Actions 第二远程。** 源码、工单、PR、tag/Release、接受与投影仍以
Gitea 为唯一权威；GitHub 只镜像同一 SHA 并执行构建。完整合同见
[../CI.md](../CI.md)。

本目录只保留历史/模板，不参与运行：

- `woodpecker/`：迁移前的自部署 Woodpecker 配置，已停用；不得再作为 MQDH 应用 CI。
- `tauri-windows.yml`、`tauri-macos.yml`：原生 Windows/macOS 本地模板，等待在
  GitHub Actions 原生 runner 上接入后删除或更新为工作流引用。
