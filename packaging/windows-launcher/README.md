# 职航 Windows 启动器

`职航.exe` 使用 `assets/branding/zhihang.ico` 作为 Windows 文件图标。它从自己的安装目录隐藏调用既有 `scripts/start.ps1`，等待本机服务就绪后返回；不创建计划任务、不提权、不改动模型配置。网页仍在用户的默认浏览器中打开。

`--stop` 调用同目录的 `scripts/stop.ps1`；`--no-open-browser` 用于隔离验证，不打开浏览器，出错返回非零而不显示对话框。仅支持这两个参数，其他参数被拒绝。原有启动和停止 CMD 保留供兼容与排错。

运行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File packaging/windows-launcher/build-launcher.ps1` 构建；系统需有 Windows .NET Framework 4.x C# 编译器。便携包构建脚本会自动执行此步骤，并将 EXE 与图标复制进发行包。输出目录 `out/` 不提交到源码。

`npm.cmd run test:portable` 在全新中文和空格路径、随机端口、空白数据下验证 EXE 启停、重复启动、端口冲突隔离以及嵌入图标。验证不打开浏览器，不访问招聘网站或付费模型。
