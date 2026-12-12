<div align="center">

<img src="assets/brand/lino.png" alt="Lino" width="96">

# Lino

**为 macOS 打造的开源 Markdown 与 LaTeX 编辑器。**

直观的视觉编辑，边写边看的 LaTeX PDF，保存在自己手中的文件。

[![Version](https://img.shields.io/badge/v0.5.0-Stable-28584b)](https://github.com/yruichen/lino/releases/tag/v0.5.0)
[![macOS](https://img.shields.io/badge/macOS-14%2B%20%C2%B7%20Apple%20Silicon-555555)](https://github.com/yruichen/lino/releases/tag/v0.5.0)
[![License: MIT](https://img.shields.io/badge/License-MIT-3b82f6)](LICENSE)

[**下载**](https://github.com/yruichen/lino/releases/download/v0.5.0/Lino-v0.5.0-macos-arm64.zip) · [Homebrew](#homebrew) · [功能](#功能) · [构建](#从源码构建) · [反馈问题](https://github.com/yruichen/lino/issues) · [English](README.md)

</div>

![Lino 浅色界面，展示带插图的 Markdown 文档与大纲侧栏](assets/screenshots/writing.png)

Lino 在同一个窗口里结合了 Markdown 视觉编辑与 LaTeX 工作区。撰写笔记、项目文档和技术文章，编辑代码、表格、公式与图表；或者排版论文，让 PDF 紧挨着源码。通过侧栏浏览文件夹、按大纲定位章节，用标签页切换文档。

## 功能

- **视觉与源码编辑** — 编辑时直接查看 Markdown 排版。按 **⌘/** 切换源码，两种模式共用撤销历史。
- **代码、公式与图表** — 代码语法高亮、可编辑表格、KaTeX 公式、Mermaid 图表与图片预览。以 `> [!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]` 或 `[!CAUTION]` 开头的提示块显示为彩色方框，与 GitHub 和 Obsidian 一致，导出 HTML 与 PDF 时保留颜色。
- **LaTeX 文档** — 编辑 `.tex` 源码，用 XeLaTeX、LuaLaTeX 或 pdfLaTeX 编译并在旁边预览 PDF。警告与错误按行列出，**⌘J** 与双击 PDF 可借助 SyncTeX 在源码和页面之间跳转，引用与文献键可自动补全；项目中未定义的引用和标签在编译前就以波浪线标出，悬停查看条目，**⌘-点按** 跳到所在处。编译需要安装 `latexmk` 与 TeX 发行版（例如 MacTeX）。
- **代码、公式与图表** — 代码语法高亮、可编辑表格、KaTeX 公式、Mermaid 图表与图片预览。
- **LaTeX 文档** — 编辑 `.tex` 源码，用 XeLaTeX、LuaLaTeX 或 pdfLaTeX 编译并在旁边预览 PDF。警告与错误按行列出，**⌘J** 与双击 PDF 可借助 SyncTeX 在源码和页面之间跳转，引用与文献键可自动补全；项目中未定义的引用和标签在编译前就以波浪线标出，悬停查看条目，**⌘-点按** 跳到所在处；悬停公式即可看到排版效果，并使用文档自己定义的宏，无需编译。编译需要安装 `latexmk` 与 TeX 发行版（例如 MacTeX）。
- **LaTeX 项目** — 多文件项目有专属侧栏：主文件、按读入顺序排列的章节、参考文献、图片以及逐文件的警告数，另有覆盖整个项目的章节、标签与引用结构视图。在任一章节按 **⌘B** 即编译主文件。
- **BibTeX 文献库** — `.bib` 文件以可搜索、可排序的文献库打开，右侧显示所选条目。可编辑字段、键与类型，也可新增、复制、删除条目；每次修改是一步撤销，文件的其余内容保持不变。粘贴 DOI 或 arXiv 编号即可添加条目：Lino 在 doi.org 查到后整理格式，先预览再加入。看似同一作品的条目会被标出。**Cite** 会把 `\cite{键}` 写入你最近使用的 LaTeX 文档，论文自己的 `.bib` 还没有该条目时一并复制过去，**⌘/** 切换到源码。
- **CSV 表格** — `.csv` 或 `.tsv` 文件以表格打开，标题行始终可见。点按单元格直接输入即可修改，在最后一行输入即可添加新行，可粘贴从电子表格拷贝的单元格，用 **⌘F** 筛选行。右键点按单元格可插入、删除、排序行与列，或把表格拷贝为 Markdown。每次修改是一步撤销，只改动涉及的单元格，文件不会被重新格式化。**⌘/** 切换到文本。
- **我的文献库** — 把读过的文献集中在一个由你选择位置的 `.bib` 中，也可以直接用 Zotero 等文献管理工具导出的文件。输入 `\cite{` 时，它的条目与项目中的条目一同列出，选中后自动带入论文的 `.bib`。
- **阅读 PDF** — PDF 留在你自己的文件夹中，在独立标签页里打开。所在页、书签（**⌘D**）与高亮记在 PDF 旁一个小的隐藏文件里，PDF 本身从不修改。高亮文字（**⌃⌘H**）会以引文写入同一标签页中显示在 PDF 旁的 Markdown 笔记，并附回到该页的链接。
- **论文与我的文献库** — Lino 在本机读出 PDF 的 DOI 或 arXiv 编号，在页面上方显示它在“我的文献库”中的条目并可 **Cite**；不在库中的论文可一步查找并加入。侧栏 **Papers** 页列出文件夹中所有 PDF 的阅读位置、高亮、笔记以及是否已在文献库，并可按这些筛选。
- **审阅与批注** — 用 CriticMarkup 在普通 Markdown 中提出修改并写批注（`{++新增++}`、`{--删除--}`、`{~~旧~>新~~}`、`{>>批注<<}`），显示为修订标记。打开 **建议修改**（**⇧⌘E**）后，输入和删除的内容都会成为修改建议；选中文字按 **⇧⌘C** 即可批注。光标放进标记里即可接受、拒绝或解决；可从状态栏或 **格式 ▸ 审阅** 逐条前往，也可一次接受全部建议。导出时同样显示为修订标记。
- **文件导航与搜索** — 文件树与大纲侧栏、可查找文件和标题的 **⌘P** 快速打开、**⇧⌘P** 命令面板，以及支持正则表达式的查找替换。
- **写作工具** — 专注模式、打字机模式、全文与选区字数统计，在文首信息里写 `word-goal: 1500` 即可设定字数目标，可调字体、行距和页面宽度。
- **写作工具** — 专注模式、打字机模式、全文与选区字数统计，可调字体、行距和页面宽度。
- **闪卡** — 在笔记中写下 `术语 :: 解释`（用 `:::` 可正反两面复习），或在问题和答案之间放一行只有 `?` 的内容，即可生成卡片。通过 **显示 ▸ 复习闪卡** 或状态栏中的待复习数量逐张复习，按“重来、困难、良好、简单”评分后，Lino 会安排下次复习时间。复习进度保存在卡片后的隐藏注释中，随笔记一起保存。
- **写作工具** — 专注模式、打字机模式、全文与选区字数统计，可调字体、行距和页面宽度。点标题旁的箭头可折叠该节，也可在 **显示** 菜单中一次折叠全部章节，把长稿收成大纲来看。
- **写作工具** — 专注模式、打字机模式、全文与选区字数统计，可调字体、行距和页面宽度。点标题旁的箭头可折叠该节，也可在 **显示** 菜单中一次折叠全部章节，把长稿收成大纲来看。在 **格式** 菜单或大纲的右键菜单中，可把一节连同其小节上移、下移，或整体提升、降低标题级别。
- **写作检查** — **显示 ▸ 检查写作** 会标出连写两遍的词、多余的空格、标点前的空格、过长的句子，以及英文中“in order to”这类冗长说法。悬停在下划线上即可采用建议或忽略。选定修改之前，文本不会有任何变化。
- **浅色与深色主题** — 六组配对主题、自定义主题导入与导出，以及背景图片。
- **窗口布局与界面密度** — 在 **设置** 中选择项目或专注布局，以及舒适或紧凑的界面。
- **本地文件** — 直接打开和保存 `.md` 与 `.tex` 文件，支持可选自动保存、草稿恢复与外部修改检测。
- **文本工具** — “编辑 ▸ 行”可按自然顺序排序、反转、去重、合并行并清理行尾空白，“编辑 ▸ 更改大小写”可转换字母大小写，Markdown 与 LaTeX 通用。
- **导出与打印** — 独立 HTML、PDF 导出与打印。

界面支持 **English、简体中文、繁體中文、日本語、한국어、Español、Français 和 Deutsch**。

![Lino 深色界面，展示 Rust 代码高亮与数学公式排版](assets/screenshots/code-and-math.png)

## 下载

需要 **Apple Silicon 芯片与 macOS 14 或更新版本**。

### Homebrew

```bash
brew install --cask yruichen/tap/lino
```

### 直接下载

**[下载 Lino v0.5.0 macOS 版 →](https://github.com/yruichen/lino/releases/download/v0.5.0/Lino-v0.5.0-macos-arm64.zip)**

解压后将 **Lino.app** 移到**应用程序**目录，或打开 DMG 把 Lino 拖到「应用程序」。发行说明与校验值见[发布页](https://github.com/yruichen/lino/releases/tag/v0.5.0)。

用 **⌘N** 新建文档，**⌘O** 打开文件，**⇧⌘O** 打开文件夹。暂不支持从 Finder 的「打开方式」打开文件。访问受保护的位置时，macOS 可能请求权限；如果曾拒绝，可检查 **系统设置 → 隐私与安全性 → 文件与文件夹**，再重新打开。无需账号、辅助功能或完全磁盘访问权限。

当前 macOS 构建采用临时签名，**尚未经过 Apple 公证**。如果系统阻止首次启动，可在**系统设置 → 隐私与安全性 → 仍要打开**中确认此应用。

Lino 正在持续开发，Markdown 兼容、无障碍和打印排版仍需测试。目前尚未提供 Windows 和 Linux 版本。

## 开始使用

按 **⌘O** 打开 Markdown 文件，或按 **⌘N** 新建文档。[展示样稿](examples/showcase/Lino-Showcase.md)包含正文、图片、代码、表格、公式与图表；打开时请保留旁边的图片目录。

| 操作                | 快捷键   |
| ------------------- | -------- |
| 快速打开            | ⌘P       |
| 命令面板            | ⇧⌘P      |
| 保存 / 另存为       | ⌘S / ⇧⌘S |
| 查找 / 下一个匹配   | ⌘F / ⌘G  |
| 切换视觉 / 源码模式 | ⌘/       |
| 编译 LaTeX          | ⌘B       |
| 设置                | ⌘,       |

界面语言位于 **设置 → 语言**。

<details>
<summary>文件与恢复支持范围</summary>

当前支持不超过 64 MiB 的普通 UTF-8 文件，保留 BOM 和混合换行。恢复副本以未保存文档打开，无法恢复尚未持久化的输入。自 v0.2.1 起，设置与恢复数据存放在新位置；v0.2.0 及更早版本的设置、文件夹与恢复副本不会导入。

</details>

## 从源码构建

需要运行 macOS 14 或更新版本的 Apple Silicon Mac、Xcode 命令行工具、Rust/Cargo，以及 Node.js 24.11 或更新版本和 npm。

```bash
git clone https://github.com/yruichen/lino.git
cd lino
npm ci
npm run desktop:build
open ".local/build/Lino Dev.app"
```

`Lino Dev` 是开发副本：设置与草稿单独存放，也不接管双击打开的文件，可与已安装的 Lino 并存。要构建用于安装的应用，运行 `npm run desktop:package` 并使用 `.local/distribution` 中的 DMG。

Lino 的窗口、菜单与文件访问由 Rust 实现，界面与编辑器是系统 WebView 中的网页，共享文档服务同样使用 Rust。构建后的应用无需 Node.js 或开发服务器。重新构建前请退出 Lino。参数与冒烟测试见 [apps/desktop](apps/desktop/README.md)。

v0.2.0 及更早版本发布的是 Swift/AppKit 应用，其代码已在 v0.3.0 之后移除，可在 Git 历史中查阅。

## 参与贡献

欢迎提交 Bug、功能建议和 Pull Request。[反馈问题](https://github.com/yruichen/lino/issues)时，请附上 macOS 版本、复现步骤，以及相关的最小示例文档。

## 许可

采用 [MIT](LICENSE) 许可。Lino 独立于 Typora 及其开发者，署名与许可范围见 [NOTICE.md](NOTICE.md)。

感谢 [REA — Reverse Engineer Anything](https://github.com/morluto/rea) 提供应用分析工具与工作流。
