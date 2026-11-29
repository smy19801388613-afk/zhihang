# 职航 Windows x64 安装器

这是实际的 C# / WinForms 单文件安装程序，不是重命名的 ZIP。EXE 内含指定版本的原始 Windows 便携包和逐文件 SHA-256 清单。安装器使用 Windows .NET Framework，运行包包含 Node.js；构建目标为 Windows 10/11 x64、.NET Framework 4.8。

## 安装行为

- 默认目录：当前账户的 `%LOCALAPPDATA%\Programs\Zhihang`，可自行更改为其他新目录或空目录。
- 不要求管理员，不修改系统 PATH，不在安装期间联网，不自动调用模型或提交申请。
- 默认仅安装。“创建桌面启动/停止快捷方式”和“安装后启动”均默认不勾选，只有用户明确勾选后才执行。
- 非空目标立即拒绝；不会升级覆盖、删除旧程序或旧档案。已有版本请安装到新目录，资料迁移需另行核对，不能直接覆盖 `data`。
- 校验嵌入 ZIP、发行版本和每个文件，拒绝非法路径、链接及特殊文件。在同级临时目录完整解包并校验后移入目标目录，移除唯一 ZIP 根前缀。
- 发生安装错误时，已创建的随机 `.zhihang-install-*` 临时目录可能保留，错误信息会给出位置。安装器不递归清理用户目录。磁盘需能容纳约 237 MiB 的已展开文件；建议至少 350 MiB 可用空间。
- 此版本没有创建注册表卸载项。需要移除时先运行安装目录的“停止职航.cmd”，备份 `data` 后再手动移除该安装目录和自己创建的快捷方式。`data` 可能含自己的简历、模型配置及申请资料。
- 原组件许可完整保留在安装目录的 `runtime/LICENSE`、`THIRD_PARTY_NOTICES.txt` 和依赖目录中，安装窗口可阅读主要许可。EXE 尚未数字签名，发布时应同时提供 SHA-256 校验值，不宣称有已验证发行者签名。

运行产品时，网页默认访问 `http://127.0.0.1:4317`；PDF 和模拟浏览器功能还需要可启动的 Edge/Chrome/Chromium。首次为无个人数据的规则演示模式。真实模型由使用者另行配置；安装器不附任何账号、密钥或浏览器登录信息。

## 从源码复现

所需安装器源码：`Installer.cs`、`Installer.manifest`、`build-installer.ps1`；测试脚本为 `verify-installer.ps1`。统一图标来自仓库 `assets/branding/zhihang.ico`；主程序启动器源码位于 `packaging/windows-launcher`。没有依赖未附带的私有编译辅助文件。

安装器的 EXE 文件图标、窗口图标、标题旁的品牌标志，以及安装后的启动和停止快捷方式使用同一套职航图标。快捷方式指向 `职航.exe`，停止快捷方式附带 `--stop`；原 CMD 文件保留用于兼容与排错。图标嵌入编译产物，不依赖开发者电脑上的路径。

先在职航项目根目录执行 `npm.cmd run package:windows` 获得干净的 `releases/zhihang-<版本>-windows-x64.zip`，或使用已核验的相同发行 ZIP。不要把已运行、含 `data` 的目录重新压缩成输入。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\packaging\windows-installer\build-installer.ps1 -PortableZip .\releases\zhihang-0.12.2-windows-x64.zip -OutputDirectory .\installer-out
```

构建脚本接受任意输入 ZIP 绝对或相对路径；输出目录也可指定。它读取包内 `RELEASE.json`，生成逐文件清单和 `BuildInfo.cs`，使用系统 `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe` 编译为 x64 WinExe，嵌入 `asInvoker` manifest、ZIP 和清单。哈希使用 .NET API，不依赖 PowerShell 的 `Get-FileHash` 模块。

输出包括 `zhihang-<版本>-windows-x64-setup.exe` 和 `build-report.json`。`compile.rsp` 记录本次准确编译参数。源码包无需附带大 ZIP；重新构建会自动生成资源清单。传统 .NET Framework 编译器的 PE 时间戳可能导致重复构建 EXE 哈希不同，不能承诺二进制逐字节可复现；嵌入运行包及安装后文件可逐字节校验。

## 无交互验证

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\packaging\windows-installer\verify-installer.ps1 -Setup .\installer-out\zhihang-0.12.2-windows-x64-setup.exe -PortableZip .\releases\zhihang-0.12.2-windows-x64.zip
```

测试自动创建新的独立目录，比较安装后的全部文件与原始 ZIP 的大小及 SHA-256，检查非空目录拒绝和保留、错误路径拒绝、解包不启动/不建桌面快捷方式、界面预览。测试还比较两个 EXE 的 Windows 图标与品牌 ICO 的像素，并在独立目录创建及核对快捷方式（不修改真实桌面）。然后以随机端口和 `职航.exe --no-open-browser` 启动。测试清除子进程中的模型配置环境变量，关闭岗位发现与 JobSpy，只读检查本机 `/api/status`、`/api/state` 与首页 HTTP 200，最后通过 `职航.exe --stop --no-open-browser` 只停止测试目录对应的服务。报告写入新测试目录的 `report.json`；测试不修改产品生产数据、不访问招聘网站或付费 API。

EXE 自测入口：

```powershell
& .\zhihang-0.12.2-windows-x64-setup.exe --extract-only 'C:\new-empty-install-dir'
& .\zhihang-0.12.2-windows-x64-setup.exe --render-preview 'C:\new-installer-preview.png'
```

`--extract-only` 只安装文件，不弹窗、不启动、不创建快捷方式；成功返回 0，拒绝或校验失败返回非零。`--render-preview` 只生成一张新 PNG，不显示窗体或安装。交互界面、当前用户路径及用户可选后置动作已进行源码审查；隔离启动验证不代表已在另一台实体电脑验证。
