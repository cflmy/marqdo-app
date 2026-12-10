# Plugins 页 `waiting pluginManager` 的复现与修复（2026-12-10）

## 结论

`waiting pluginManager` 不是 Tool 或 Marqdo 运行时依赖造成的；它是 **profile 丢失了 DSH 核心 bundle** 后，`ui-plugin-manager` 页面等不到 Host 的 `pluginManager` 服务。重装应用不会清空 `MQDH_HOME`，所以同一个坏 profile 会被继续使用，"重装也没修"。

复现：把 beta.8 的一个已初始化 home 的 profile 改为只保留 `@deepseek-ai/dsh-web-app`，启动后日志出现：

```text
creation-recommendations ... pending (waiting for services: tools, pluginManager, ...)
plugin-recommendations ... pending (waiting for services: pluginManager, ...)
dsh: warning: 37 entries did not activate
```

Plugins 页因此一直等 `pluginManager`。补回 `@deepseek-ai/dsh-base` 后页面立即恢复。

## 根因链

1. beta.8 的启动器为了保留用户在 Plugins 页的启用/禁用选择，不再每次重写 `harness/profiles/mqdh/package.json`。
2. 一个来自早期版本或被手工改过的 profile 可能缺少 `@deepseek-ai/dsh-base` 或 `@marqdo/mqdh-bundle`。
3. beta.8 原样保留该列表；`plugin-manager` 是 `dsh-base` 的 Host 服务，缺失时页面只能等待。
4. 安装器的覆盖安装保留 `MQDH_HOME`，所以重装不修复该文件；`mqdh bootstrap --force` 只修 Runtime/Tool，也不修 profile。

## 修复

启动器现在在每次启动时规范化 profile 的核心 bundle：

- 必选、按序补齐：`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@marqdo/mqdh-bundle`；
- 保留用户已选的其它 bundle 及其顺序；
- `dsh-cflmy-wiki` 仍是可选：用户没选就不自动启用，选了则放到产品 bundle 之后，Wiki 自身失败不会阻塞核心服务；
- 只在确有变化时写文件，不每次重写用户选择。

## 当前 beta.8 的立即恢复

关闭应用后移除 profile 目录，启动器会重建核心 profile；会话、项目、知识库等数据在 `MQDH_HOME/harness` 的其它目录，不会被删除。

Windows PowerShell：

```powershell
$home = Join-Path $env:USERPROFILE ".local\share\marqdo-harness"
Rename-Item "$home\harness\profiles\mqdh" "mqdh.bak-$(Get-Date -Format yyyyMMddHHmmss)"
```

Linux/macOS：

```sh
mv ~/.local/share/marqdo-harness/harness/profiles/mqdh \
   ~/.local/share/marqdo-harness/harness/profiles/mqdh.bak-$(date +%Y%m%d%H%M%S)
```

若设置了自定义 `MQDH_HOME`，把命令中的路径换成该目录下的 `harness/profiles/mqdh`。

重启后 Plugins 页在缺少 Tool 时仍应正常打开；Tool 缺失只会让知识编译/阅读显示 locator 或"补装默认工具"，不会让插件页等待。

## 实测

- 删除坏 profile 后用 beta.8 原始发布树启动：profile 重建为 base + web-app + wiki + mqdh-bundle，Plugins 页正常。
- 用修复后的启动器启动只有 web-app 的坏 profile：自动补回 base/web/mqdh-bundle，Plugins 页正常，Wiki 保持未启用。
- 全新 profile 的 bundle 顺序为 base、web-app、mqdh-bundle、wiki；Plugins 页正常。

## 边界

- 插件页依赖的是 **DSH base** 的 `plugin-manager`，不是 Marqdo/MQDH bundle；把 `dsh-base` 从 profile 中删掉必然破坏 Host 服务，启动器会把这种状态视为需要修复的坏 profile。
- 自动规范化进入下一次应用构建；当前 beta.8 使用上面的 profile 重置路径立即恢复。
- 用户自己写的 `cordis.patch.yml` 仍可能禁用 `plugin-manager`；本修复不覆盖用户显式 patch。
