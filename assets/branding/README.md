# 职航图标

统一图形为紫色圆角底板与白色航向标记，沿用职航演示材料的风帆／叶片轮廓。

`zhihang.svg` 是原创矢量母版。运行 `npx tsx scripts/build-branding.ts` 可重新生成网页、扩展 PNG 及 Windows ICO，需要安装项目依赖和 Playwright Chromium。生成后的资源已随源码提供，使用者安装软件时不需要这些构建工具。

Windows ICO 包含 16、24、32、48、64、128、256 像素图层；网页使用 SVG/favicon 与 Apple touch icon；扩展提供 16、32、48、128 像素 PNG。修改母版后应运行生成脚本，再重新构建网页、便携包和 Windows 安装程序。
