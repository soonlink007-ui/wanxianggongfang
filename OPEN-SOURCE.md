# 开源组件清单

本项目优先复用口碑好、维护活跃、许可证友好的开源组件；无法整合的
（如与空间依赖版本冲突的 pptxgenjs / exceljs / fabric），参照开放规范
或其做法自行实现，不引入无法在空间运行时工作的重型服务。

| 组件 | 用途 | 许可证 |
| --- | --- | --- |
| Cropper.js | 图片裁剪 / 旋转 / 翻转 | MIT |
| Konva | 图片标注画布（画笔、文字） | MIT |
| 系统原生播放器 | 视频播放：苹果 iOS 自带播放器 / 安卓系统全屏（v1.4 起不用 Video.js，手机内嵌网页里 JS 播放器容易卡顿） | 系统自带 |
| WaveSurfer.js | 音频波形显示与选区 | BSD-3-Clause |
| docx | Word (.docx) 文件生成 | MIT |
| jsPDF | PDF 文件生成 | MIT |
| html-to-image | 页面渲染为图片（PDF/图片导出，保留中文排版与现代 CSS 颜色） | MIT |
| 自写 ZIP 模块 | OOXML 打包（PPT/Excel）与读取范例文字（JSZip 含 new Function 无法在空间运行，参照 ZIP 规范实现） | — |
| Lucide | 界面图标 | ISC |
| React / TanStack Query / Drizzle / Zod / Tailwind CSS | 应用框架（空间运行时自带） | MIT |

PPT (.pptx) 与 Excel (.xlsx) 按 ECMA-376 OOXML 开放规范生成，
视频/音频以标准 media 关系嵌入 PPT。
