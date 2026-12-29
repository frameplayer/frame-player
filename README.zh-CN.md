<p align="center">
  <img src="src-skathi/icons/icon.svg" width="88" height="88" alt="">
</p>

<h1 align="center">Frame Player 2</h1>

<p align="center">
  适用于 Windows 和 macOS 的免费开源视频播放器，基于 <b>libmpv</b>。<br>
  如今是原生应用：电影和界面由同一个进程绘制，内部没有浏览器引擎。
</p>

<p align="center">
  <a href="https://github.com/frameplayer/frame-player/releases"><img src="https://img.shields.io/github/v/release/frameplayer/frame-player?include_prereleases&filter=v2*&label=beta&color=f0843a" alt="最新测试版"></a>
  <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS-f0843a" alt="Windows 和 macOS">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/frameplayer/frame-player?color=f0843a" alt="许可证：GPL-3.0"></a>
  <a href="https://frameplayer.app/zh/support"><img src="https://img.shields.io/badge/support-%E2%9D%A4-f0843a" alt="支持本项目"></a>
</p>

<p align="center">
  <a href="https://frameplayer.app/zh/v2"><b>网站</b></a> ·
  <a href="#安装"><b>下载测试版</b></a> ·
  <a href="https://frameplayer.app/zh/plugins">插件</a> ·
  <a href="#第-1-版">第 1 版</a> ·
  <a href="https://frameplayer.app/discord">Discord</a> ·
  <a href="https://frameplayer.app/zh/support">♥ 支持</a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.ru.md">Русский</a> · <b>简体中文</b>
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=ST4mPw3EGD8"><img src="docs/intro-v2-zh.webp" width="900"
       alt="Frame Player 2 的窗口：画面中是一个环绕着炽热红色吸积盘的黑洞，顶部是影片标题和窗口按钮，底部是悬浮的玻璃控制栏，模糊着它身后的画面；指针停在进度条上，上方显示“太阳耀斑”章节的预览"></a>
</p>

<p align="center">
  <sub><a href="https://www.youtube.com/watch?v=ST4mPw3EGD8">▶ 在 YouTube 上观看第 2 版介绍短片</a>，46 秒，有中文字幕。</sub>
</p>

Frame Player 2 可播放文件、链接和种子。解码由 mpv 完成，因此格式支持、硬件加速和 HDR 都与 mpv 相同；mpv 直接把画面绘制到界面中，而界面由 [Skathi](https://github.com/argon-chat/skathi) 在显卡上渲染。第 1 版为此在播放器旁边运行着一个 webview，第 2 版则完全没有。

目前是**测试版**：日常观看没有问题，但仍有 Bug。你可以直接在播放器里报告，无需 GitHub 账号。它与[第 1 版](#第-1-版)并存安装，不会改动第 1 版的任何内容。

## 目录

- [第 2 版的新功能](#第-2-版的新功能)
- [其他功能](#其他功能)
- [安装](#安装)：[Windows](#windows) · [macOS](#macos) · [从第 1 版迁移](#从第-1-版迁移)
- [插件](#插件)
- [配置](#配置)
- [快捷键](#快捷键)
- [隐私](#隐私)
- [构建](#构建)：[macOS](#macos-1) · [Windows](#windows-1) · [测试](#测试)
- [项目结构](#项目结构)
- [第 1 版](#第-1-版)
- [赞助者](#赞助者)
- [许可证](#许可证)

## 第 2 版的新功能

**更轻。** 处理器占用，以单个核心的百分比计，包含系统绘制窗口的开销：

| | 第 1 版 | 第 2 版 |
|---|--:|--:|
| Windows，全屏播放 4K 电影 | 15.9% | 5.1% |
| Windows，开始界面 | 6.2% | 0.5% |
| macOS，全屏播放 4K 电影 | 50.3% | 36.5% |

<sub>测试版 94 对比 1.52.0（Windows 11、Ryzen 7 9800X3D、RTX 5080）和 1.53.1（macOS 26、M3 Max），2026 年 12 月 12 日测得。在 Mac 的小窗口中，两个版本大致相当。其他播放器的数据和测试方法见 [docs/benchmarks.md](docs/benchmarks.md)（英文）。</sub>

**能看见电影的玻璃。** 控制栏和标题模糊的正是身后的那一帧画面。宽银幕电影的黑边不会糊进玻璃里，玻璃下的字幕也保持原本的颜色。另有“磨砂”和“极简”两种主题。

**控制栏想放哪儿就放哪儿。** 除了横跨窗口的控制栏，还有悬浮控制栏：把它拖到画面上的任何位置，它就留在那里。菜单和设置在各自的窗口中打开，无论播放器多小，都可以超出它的边缘。

**没有章节也能跳过片头和片尾。** 播放器会把一集的声音和相邻的一集对比，重复的片段就是片头和片尾。这一切都在你的电脑上完成。没有可对比的内容时，时间取自开放数据库 IntroDB 和 AniSkip。

**平滑运动。** 神经网络在电影原有的帧之间绘制新的帧，最高可达显示器的刷新率。默认关闭，并且需要性能足够的显卡。

**超分辨率。** Windows 上可使用 RTX 和 Intel，macOS 26 上可使用 Apple 自带的超分辨率，也可以使用播放器自己的神经网络，电影和动画各有一套。播放器只列出你的电脑支持的那些。

**插件。** 插件会在播放器中添加自己的栏目，例如你的 Jellyfin 或 Plex 服务器。见[插件](#插件)。

**更好用的迷你播放器。** 在 Mac 上双指捏合即可调整大小；从进度条向上拖动，就能精确到秒地跳转；把它推过屏幕边缘，它会收成一个小标签。

**一个播放队列装下所有来源。** 文件、链接和种子可以放在同一个播放队列中，队列还能保存为播放列表。

**把自己的文件分享到房间。** 一起看时，你可以把自己硬盘上的电影直接发送给其他人，从播放器到播放器，边传边看。

**拖动时就能看到电影。** 在 Mac 上沿进度条拖动时，电影会在指针下逐帧播放。

## 其他功能

第 1 版能做的，第 2 版都能做。

**播放**

- **格式**：mpv 和 FFmpeg 能解码的都支持，带硬件加速、10 bit、HDR10、HLG 和 Dolby Vision，无需解码器包。
- **精确预览**：显示在进度条上，HDR 电影以 HDR 预览，链接也有预览；章节带名称，并有章节列表。
- **逐帧**前进和后退、A-B 循环、倍速、缩放与平移、保存或复制当前帧。
- **从上次停下的地方继续**：文件、链接和种子中的单集都可以。你选的音轨和字幕，到下一集会按语言、标题和编解码格式重新找到，而不是按编号。
- **字幕搜索**：用文件自身的哈希搜索 OpenSubtitles，找不到时按片名搜索；还可以显示第二字幕。

**来源**

- **种子边下边播**：磁力链接会变成一个播放队列，几秒钟内即可开始播放；播放位置附近的文件块优先下载，下一集会提前获取。**做种默认关闭。** 支持 RSS 订阅。
- **链接**：[yt-dlp](https://github.com/yt-dlp/yt-dlp) 能解析的都可以，也支持直接的流地址。
- **片库**：电影和剧集的简介来自 TMDB，资源来自你自己的 Torznab 服务器（Jackett、Prowlarr）；播放器不自带此类服务器。片库可以关闭。

**电视**

- **Google Cast 和 DLNA**，Mac 上还支持 AirPlay。电视能播放的就原样发送；否则会重新封装文件，或在你观看时转换视频。
- 窗口会变成遥控器：播放队列、章节和跳过按钮都作用于电视。

**一起看**

- 一个六位代码就能让多个播放器共享同一条时间线：位置、暂停、速度和集数。偏差靠微调播放速度来纠正，而不是靠跳转。
- 经过服务器的只有时间线，电影从不经过它。你可以[自己搭建服务器](services/relay/README.md)，地址在设置中填写。设计说明见 [docs/watch-together.md](docs/watch-together.md)（英文）。

界面提供**简体中文、英文和俄文**。

## 安装

| 平台 | 下载 | 要求 |
|---|---|---|
| Windows | [安装程序](https://frameplayer.app/download/v2/windows) · [便携版 .zip](https://frameplayer.app/download/v2/windows-portable) | Windows 10 或 11，x64，支持 Direct3D 12 的显卡 |
| macOS | [磁盘映像](https://frameplayer.app/download/v2/macos) | macOS 15 或更高版本，Apple 芯片 |

所有版本及其校验和也都在[发布页面](https://github.com/frameplayer/frame-player/releases)上。它们由 CI 从本仓库公开构建，见 [release-v2.yml](.github/workflows/release-v2.yml)。

播放器会自动更新：在后台下载新版本，并在你退出时安装。

### Windows

运行安装程序即可。它带有代码签名，只为当前用户安装，不需要管理员权限。便携版把设置和历史记录保存在自己的文件夹中，同样会自动更新。

使用 ARM 处理器的 Windows 电脑可以选择[第 1 版](#第-1-版)，它有原生构建；第 2 版只提供 x64 构建。

### macOS

打开磁盘映像，把 **Frame Player 2** 拖到*应用程序*文件夹。应用已使用 Apple Developer ID 签名并完成公证。

### 从第 1 版迁移

第 2 版是独立的应用，有自己的设置。首次启动时的初始设置会提出从第 1 版复制你的观看历史、设置、快捷键和字幕字体；之后也可以在*设置 → 常规 → 从 Frame Player 1 导入*中导入。第 1 版中的任何内容都不会被更改或删除，在你另作选择之前，文件仍然用第 1 版打开。已下载的种子暂时保留在第 1 版中。

## 插件

插件与播放器隔离运行：它无法读取你的文件和观看历史，也只能访问它申请过、并且你已允许的地址。

- **[插件库](https://frameplayer.app/zh/plugins)**：其中每个插件在收录之前，代码都经过人工阅读。
- **[制作自己的插件](https://frameplayer.app/plugins/docs)**：英文文档，面向开发者和 AI 智能体。插件工具包采用 MIT 许可证，因此插件可以使用任何许可证。

## 配置

常用选项都在设置里，设置中的搜索听得懂日常用语。播放器还会读取自己的 `mpv.conf`，格式与 [mpv 的选项](https://mpv.io/manual/stable/#options)相同：

| 平台 | 路径 |
|---|---|
| Windows | `%APPDATA%\app.frameplayer2\config\mpv.conf` |
| macOS | `~/Library/Application Support/app.frameplayer2/config/mpv.conf` |

便携版把它保存在自己文件夹的 `FramePlayer2-data` 中。

## 快捷键

快捷键绑定在物理按键上，因此在任何键盘布局下都能使用，并且全部可以在设置中更改。还有接近其他播放器按键习惯的预设。

| 按键 | 操作 |
|---|---|
| `Space` / `K` | 播放 / 暂停 |
| `,` / `.` | 上一帧 / 下一帧 |
| `←` / `→` | 快退 5 秒 / 快进 5 秒（`Shift`：±1 秒，精确跳转） |
| `J` / `L` | 快退 10 秒 / 快进 10 秒 |
| `Ctrl`+`←` / `→` | 上一章节 / 下一章节（macOS 上为 `⌃⌘`） |
| `0`–`9` | 跳到文件的 0–90% 处 |
| `Ctrl`+`Z` | 撤销跳转（macOS 上为 `⌘Z`） |
| `↑` / `↓` / 滚轮 | 音量 |
| `M` | 静音 |
| `[` / `]` / `=` | 减速 / 加速 / 正常速度 |
| `\` | 按住时加速播放 |
| `A` / `Shift`+`A` | 标记 / 清除 A-B 循环 |
| `PgUp` / `PgDn` | 播放队列中的上一项 / 下一项 |
| `V` / `Shift`+`V` | 开关字幕 / 下一个字幕 |
| `Z` / `Shift`+`Z` | 字幕延迟 ∓ |
| `F` / 双击 | 全屏 |
| `P` | 迷你播放器 |
| `C` | 画面设置 |
| `I` | 媒体信息 |
| `O` / `Ctrl`+`L` | 打开文件 / 打开链接（macOS 上为 `⌘L`） |
| `S` / `Shift`+`S` | 保存当前帧 / 保存带字幕的截图 |

## 隐私

无需账号，没有广告，也不会报告你在看什么。默认发送到 frameplayer.app 的只有两样东西，都不含标识符，并且都可以在*设置 → 关于*中关闭：

- **每日报告**：只在你使用播放器的日子发送，每天最多一次，内容是播放器版本、系统，以及大致的安装时长。
- **崩溃报告**：版本、系统和代码中的位置。不含文件名，也不含日志。

播放器还会检查更新和项目的[新闻](shared/announce/README.md)。需要外部服务的功能会把你要找的内容告诉该服务：搜索字幕时，会向 OpenSubtitles 发送文件的哈希，或片名和集数；片库会把你的搜索内容发送到 TMDB 和你自己的资源服务器。

## 构建

两个系统都需要：[proto](https://moonrepo.dev/proto)，它会安装 [.prototools](.prototools) 中固定的 Node.js 和 bun 版本；以及 Rust，其版本同样固定在仓库中。libmpv 和 FFmpeg 直接下载预构建的版本。更多内容和全部开发开关见 [src-skathi/README.md](src-skathi/README.md)。

### macOS

需要 Xcode 及其 Metal toolchain：

```bash
node src-skathi/scripts/libs-v2.mjs fetch macos    # 只需一次：libmpv、FFmpeg 等
src-skathi/scripts/build-macos.sh                  # 界面和可执行文件
MPV_LIB_DIR=$PWD/src-skathi/lib src-skathi/scripts/run-macos.sh dev clip.mp4
```

最后一行会在后台静音启动播放器，数据保存在 `src-skathi/runs/dev`。

### Windows

在 Git Bash 中运行，需要安装 LLVM 以提供 `libclang.dll`：

```bash
node src-skathi/scripts/libs-v2.mjs fetch windows
LIBCLANG_PATH='C:\Program Files\LLVM\bin' src-skathi/scripts/build-windows.sh
```

### 测试

```bash
cd src-skathi/app && bun install && bun run gates    # 界面：类型、检查、测试
```

Rust 部分的检查见 [.claude/rules/v2-host.md](.claude/rules/v2-host.md) 的 “Commands” 一节。

## 项目结构

两个版本并排放在本仓库中，不共用应用代码。

| 路径 | 内容 |
|---|---|
| `src-skathi/app/` | **第 2 版**的界面：Svelte 5 和 TypeScript |
| `src-skathi/src/` | 第 2 版的宿主：Rust、mpv、种子、投屏、插件 |
| `src-skathi/plugin-kit/` | 面向插件作者的工具包 |
| `plugins/` | 插件库 |
| `src/`、`src-tauri/` | **第 1 版**：基于 Tauri 2 的 Svelte |
| `services/` | 一起看的服务器和元数据代理 |
| `shared/` | 由多方共同遵守的约定，例如房间协议 |
| `site/` | [frameplayer.app](https://frameplayer.app) |
| `docs/` | 设计说明、测量数据，以及按领域整理的规则 [docs/rules/](docs/rules/README.md) |

[CLAUDE.md](CLAUDE.md) 是索引，说明代码如何工作、哪些地方不能破坏。计划见 [docs/ROADMAP-v2.md](docs/ROADMAP-v2.md)，已知问题见 [src-skathi/KNOWN-ISSUES.md](src-skathi/KNOWN-ISSUES.md)。以上均为英文。

## 第 1 版

第 1 版是稳定版，会继续提供下载：

- Windows：[x64](https://frameplayer.app/download/windows) · [ARM64](https://frameplayer.app/download/windows-arm64)
- macOS：[磁盘映像](https://frameplayer.app/download/macos)

它的功能、Homebrew 安装方式、快捷键和构建方法见[单独的页面](docs/v1/README.zh-CN.md)。

## 赞助者

Frame Player 是免费的，并将一直免费：没有付费版，没有广告。这些人帮助它保持如此：

<p>
  <a href="https://github.com/ikcv" title="akbr"><img src="https://github.com/ikcv.png?size=128" width="64" height="64" alt="akbr"></a>
</p>

[akbr](https://github.com/ikcv)

如果这个播放器帮到了你，欢迎[支持它](https://frameplayer.app/zh/support)，你的名字也会出现在这里。

有问题或想法，欢迎来 [Discord](https://frameplayer.app/discord) 交流。作者在 [X](https://x.com/risen_xx) 上分享播放器的动态。

## 许可证

本应用采用 [GPL-3.0-or-later](LICENSE) 许可证：你可以使用、研究、修改和再分发它，而你分发的任何基于它构建的东西，都必须附带同样的自由及其源代码。插件工具包采用 [MIT](src-skathi/plugin-kit/LICENSE) 许可证。

各构建以独立动态库的形式使用 **LGPL v2.1+** 授权的 **libmpv** 和 **FFmpeg**，你可以用自己构建的版本替换它们。对 mpv 所做的修改位于 [src-skathi/patches/](src-skathi/patches/)。种子功能使用 [librqbit](https://github.com/ikatson/rqbit)（Apache-2.0）。所有库及其许可证都列在 [THIRD-PARTY-NOTICES.md](src-skathi/THIRD-PARTY-NOTICES.md) 中，该文件也随应用一起分发。

Frame Player 与 mpv、FFmpeg 或 OpenSubtitles 项目均无关联。
