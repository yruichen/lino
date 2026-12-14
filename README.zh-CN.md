<div align="center">

<img src="assets/brand/lino.png" alt="Lino" width="96">

# Lino

**写 LaTeX 时看到的就像论文本身，源码一个字节都不动**

一个本地、开源的编辑器，用来写论文、记笔记、读 PDF。

[下载](#安装) · [全部功能（英文）](FEATURES.md) · [从源码构建](#从源码构建) · [反馈问题](https://github.com/yruichen/lino/issues) · [English](README.md)

</div>

![Lino 的“文档”视图里打开的一个 LaTeX 章节，侧栏是项目结构，右边是编译好的 PDF](assets/screenshots/latex-document.png)

## 为什么是 Lino

写 LaTeX 通常只有两种选择：整天对着源码，或者交给一个会改写你文件的可视化编辑器。Lino 不让你二选一。

- **像读论文一样读源码**。“文档”视图把标题、公式、引用、图、表和定理画成 PDF 里的样子。光标移到哪里，哪里就露出源码供你修改。
- **格式完全由你掌控**。`.tex` 文件一个字节都不会被改动。Lino 用你自己装的 TeX 和十二种引擎中的任意一种编译，投出去的就是你写的。
- **边写边看 PDF**。⌘B 编译，PDF 就在源码旁边，错误标在对应行上，文字和页面之间一键跳转。
- **研究的其他部分也在手边**。Markdown 笔记、带高亮的论文库、BibTeX 参考文献都在同一个窗口里，都是你文件夹里的普通文件。不需要账号，不上云。

## 有什么

- **LaTeX 项目**：侧栏按阅读顺序列出章节、参考文献、图片和警告；引用和标签自动补全；从论文、学位论文或幻灯片模板新建项目。
- **笔记**：边写边排版的 Markdown，支持双链、公式、表格、图表、任务和记忆卡片。
- **论文**：读 PDF、高亮、批注，把摘录连同引用拖进正文。
- **参考文献**：`.bib` 文件以可编辑的文献库打开，可按 DOI 和 arXiv 查找，所有论文共用一个“我的文献库”。
- **修订**：修订建议和批注、自上次保存以来的改动、版本历史。
- **导出**：PDF、Word、HTML、EPUB、幻灯片，以及从 Markdown 导出 LaTeX。

完整功能和快捷键见 [FEATURES.md](FEATURES.md)（英文）。界面支持简体中文、繁體中文、日本語、한국어 等八种语言。

![Lino 里的一篇 Markdown 笔记，包含双链、任务列表、表格和排版好的公式](assets/screenshots/notes.png)

## 安装

Lino 目前发布 **macOS 14 及以上、Apple Silicon** 版本。

```bash
brew install --cask yruichen/tap/lino
```

也可以下载 [Lino v0.5.0](https://github.com/yruichen/lino/releases/tag/v0.5.0)，把 **Lino.app** 拖进“应用程序”。应用还没有公证，macOS 可能拦下第一次启动：到 **系统设置 ▸ 隐私与安全性 ▸ 仍要打开** 里允许即可。

编译 LaTeX 还需要一个带 `latexmk` 的 TeX 发行版，例如 [MacTeX](https://www.tug.org/mactex/)。

> [!NOTE]
> v0.5.0 比本页介绍的大部分功能都早。“文档”视图、“项目 / 笔记 / 资料库”侧栏、十二种引擎和新设计都已在 `main` 上，会随下一个版本发布。想现在就用，请从源码构建。

## 从源码构建

需要 Rust、Node.js 24.11 或更高版本；在 macOS 上还需要 Xcode 命令行工具。

```bash
git clone https://github.com/yruichen/lino.git
cd lino
npm ci
npm run desktop:build
```

在 macOS 上会生成 `.local/build/Lino Dev.app`，这是一个有独立设置的开发版，可以和正式安装的 Lino 并存。`npm run desktop:package` 生成用于安装的 DMG。

在 Linux 上，先装好 WebKitGTK、GTK 和 xdo 的开发包（Debian 和 Ubuntu 上是 `libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev`），构建结果在 `target/release/lino-desktop`。Linux 和 Windows 版本在 CI 中测试，但还没有发布。

## 参与贡献

欢迎提交问题、想法和 PR。[提交 issue](https://github.com/yruichen/lino/issues) 时请写明系统、复现步骤，能附上一个小的示例文件更好。

## 许可

[MIT](LICENSE)。Lino 与 Typora 无关；许可范围和致谢见 [NOTICE.md](NOTICE.md)。
