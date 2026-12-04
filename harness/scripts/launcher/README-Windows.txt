# MQDH 便携版（Windows x64）

1. **双击 `MQDH.exe` 即可使用，无需终端。**
   首次启动会用内置 `runtime-deps/` 安装 Marqdo 运行时，然后自动打开
   MQDH 工作台窗口（复用 DSH 前端，当前实验版仅做少量品牌化，见
   `marqdo-app-harness#25`）。
2. 后台服务会继续运行，浏览器窗口关闭不停止服务。需要退出时，运行：

   ```text
   MQDH.exe --stop
   ```

   也可以为它创建一个带 `--stop` 参数的快捷方式。
3. 用户数据默认保存在 `%LOCALAPPDATA%\MQDH\data`；设置 `MQDH_HOME`
   环境变量可迁移。删除安装目录不会删除用户数据。
4. 高级/诊断用途：`mqdh.cmd <bootstrap|status|doctor|repair|report|...>`；
   普通用户不需要使用命令行。
5. 本实验版未签名，Windows 可能显示 SmartScreen 提示；请核对发布页的
   SHA256。正式安装器、签名与桌面集成见
   <https://github.com/cflmy/marqdo-app/issues>。

故障排查：`%LOCALAPPDATA%\MQDH\data\launcher.log`。
