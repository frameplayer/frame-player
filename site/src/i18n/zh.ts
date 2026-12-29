/*
  The Simplified Chinese site. Typed against en.ts, which defines every key;
  written against docs/zh-glossary.md and the player's own `zh` dictionary
  (src/lib/i18n/zh.ts), so the site calls a thing what the program calls it
  — 种子, 用户 for its peers, 投屏, 一起看, 片库, 边下边播.

  The glossary's style rules hold here too: full-width punctuation, a
  half-width space between Han characters and Latin words or digits, 你 where a
  pronoun is needed at all, every count with its measure word.
*/
import type { Translation } from './index.ts'

export const zh: Translation = {
  meta: {
    title: 'Frame Player：适用于 Windows 和 macOS 的视频播放器',
    description:
      '基于 mpv 的免费开源视频播放器，支持 Windows 和 macOS：种子边下边播，原画质投屏到电视，任何内容都能从上次的位置继续。',
    imageAlt: 'Frame Player：文件、链接、磁力链接，一个播放器全部搞定。',
  },

  nav: {
    toTop: 'Frame Player，回到顶部',
    home: 'Frame Player，返回首页',
    sections: '页面导航',
    open: '打开任何内容',
    torrents: '种子',
    tv: '投屏',
    together: '一起看',
    everything: '更多功能',
    download: '下载',
  },

  theme: {
    legend: '主题',
    systemTitle: '跟随系统',
    system: '跟随系统',
    light: '浅色',
    dark: '深色',
  },

  lang: {
    legend: '语言',
    hint: '此页面也有简体中文版。',
    open: '阅读中文版',
    dismiss: '关闭',
  },

  hero: {
    title: ['文件、链接、磁力链接，', '一个播放器全部搞定。'],
    lede:
      'Frame Player 是一款基于 mpv 的免费开源视频播放器，适用于 Windows 和 macOS。' +
      '支持种子边下边播，无需转码即可投屏到 Chromecast 和 DLNA 电视，还能和朋友一起看。',
    support: '喜欢这个播放器？欢迎支持这个项目',
    shot:
      'Frame Player 正在播放种子中的 4K 文件：进度条上方是后面某个场景的悬停预览，进度条上有章节标记，画面上有“跳过片头”按钮。',
  },

  download: {
    windows: '下载 Windows 版',
    macos: '下载 macOS 版',
    windowsArm: 'Windows ARM 版',
    version: '版本 {version}',
    platforms: 'Windows 10/11{sep}Apple Silicon',
    license: '开源，GPL-3.0',
    installs: '{n}+ 次安装',
  },

  open: {
    h: '只要是视频，都能打开',
    lede:
      '文件、文件夹、链接、磁力链接、`.torrent` 文件以及资源的 RSS 订阅，都在同一个窗口中打开。播放由 libmpv 完成，mpv 能播放的一切，包括 MKV、HEVC、AV1、HDR 和杜比视界，这里都能播放。',
    checks: [
      '**打开一集，整个文件夹就成了播放队列**，按自然顺序排列：第 2 集在第 10 集之前。',
      '**视频网页通过 yt-dlp 打开**，链接第一次需要它时，播放器可以帮你安装。',
      '**重启后也能继续播放**，种子里的某一集也一样。',
    ],
  },

  torrents: {
    h: '边下载，边观看',
    lede:
      '粘贴磁力链接或打开 `.torrent` 文件，Frame Player 会在下载的同时开始播放。播放位置附近的文件块优先下载，进度条会标出已经下载好的部分，跳转之前就知道能不能马上播放。',
    checks: [
      '**打开之前不会下载任何内容**，做种默认关闭。',
      '**资源自带的字幕会自动加载**，下一集会提前下载。',
      '**卡顿时会说明原因：**下载速度、用户数，以及文件已下载了多少。',
    ],
    more: '种子边下边播的原理',
  },

  tv: {
    h: '投屏到电视，无需重新封装',
    lede:
      '一个按钮即可投屏到 Chromecast、DLNA 电视，或者（在 Mac 上）支持 AirPlay 的电视。列表中的每台电视都会说明*这个*文件将如何处理；如果电视能直接播放这个资源（常见的是带杜比音频的 4K HEVC HDR），就完全不会转码。',
    checks: [
      '**否则会重新封装文件**，视频流直接复制而不是重新编码，几秒钟就能准备好。',
      '**种子在下载过程中也能投屏。**',
      '**窗口变成遥控器：**快捷键、章节和播放队列都能控制电视，断开连接后在电脑上继续播放。',
    ],
    more: '投屏详解',
  },

  together: {
    h: '两台电脑，同一条时间轴',
    lede:
      '分享一个六位代码，房间里的每个人进度一致、同时暂停、看同一集。一个人跳转，另一个人也会落在同一帧上，网速慢也一样。',
    checks: [
      '**靠微调播放速度纠正偏差，而不是跳转**：以 103% 的速度播放十秒，差距就消失了，画面不会跳动。',
      '**房间会等正在缓冲的人**，然后自动继续。',
      '**种子无需各自粘贴：**大家会自动连接同一个种子的用户。经过中转服务器的只有时间轴，视频从不经过。',
    ],
    more: '一起看的原理',
  },

  subs: {
    h: '一开始就对得上的字幕',
    lede:
      'Frame Player 按文件哈希在 OpenSubtitles 上搜索，找到的是与你手里完全相同的版本，而不是按片名猜测。按片名搜索只是备选，面板会告诉你用的是哪一种。',
    checks: [
      '**下载前就会标出帧率不匹配**：25 fps 的字幕配上 23.976 fps 的文件，看得越久偏差越大。',
      '**控制栏显示时，字幕会移到它上方**，你设置的延迟会为该文件保留。',
      '**第 1 集选的配音，第 2 集会自动再选上**，按语言和音轨名称匹配，而不是按音轨编号。',
    ],
    more: '字幕为什么会不同步',
  },

  catalog: {
    h: '不离开播放器，找到想看的内容',
    lede:
      '浏览海报、分季信息和本地化片名，然后从你自己的 Torznab 索引器（例如 Jackett 或 Prowlarr）中挑选资源，播放器本身不内置任何索引器。资源以种子方式打开，同样支持继续播放和播放队列。',
    checks: [
      '**资源按画质排序**，其次是动态范围，最后是做种数。',
      '**播放器不带任何 API 密钥**：元数据通过项目自己的代理获取。',
      '**这是唯一会发送你搜索内容的功能**，所以它可以关闭，其他功能不依赖它也能正常使用。',
    ],
  },

  resume: {
    h: '无论看什么，都能接着上次看',
    lede:
      '文件、链接和种子里的剧集，都会从你停下的地方继续。开始界面列出所有没看完的内容，每一项都配有取自视频本身的封面帧。',
    checks: [
      '**看完的视频会自动从列表中移除**，种子会记住你看过哪几集。',
      '**一季只占一行，而不是九张卡片**，点击即可继续你正在看的那一集。',
    ],
  },

  picture: {
    h: '画面裁剪与调节，边看边调',
    lede:
      '自动裁剪会测量整个文件中的帧，去掉压制在视频里的黑边，窗口也会随画面改变形状。亮度、对比度、饱和度和伽马实时调节，菜单不会挡住画面。',
    checks: [
      '**一次选择覆盖整季**：每一集单独测量，所以画幅更宽的大结局不会按试播集的黑边被裁掉。',
      '**正在下载的种子也能用。**',
      '**调整可应用于单个文件、它所在的播放列表或所有文件**；两者冲突时，播放器会问你保留哪一个。',
    ],
    more: ['自动裁剪如何找到黑边', '为什么同一个视频在 mpv 里比在 QuickTime 里暗'],
  },

  everything: {
    h: '缺了才会注意到的细节',
    lede: '其他播放器总差那么一点的小地方。',
    cells: [
      { h: '半秒左右就出现在屏幕上', p: '在 Apple Silicon Mac 上，从点击到窗口可用只需 **0.56 秒**：所有东西都在需要时才加载。' },
      { h: '实时媒体信息', p: '编码、分辨率、声道布局和实际码率，面板打开期间每秒刷新。' },
      { h: '窗口记得自己的位置', p: '启动时恢复大小和位置，或者让窗口贴合视频，同时不超出屏幕。' },
      { h: '预览就是你将跳到的那一帧', p: '指针停下后，进度条缩略图会精确到那一帧，而不是它前面的关键帧。' },
      { h: '真正认得片头的“跳过片头”', p: '章节按完整标题匹配，所以“Ending the war for good”永远不会被当成片尾。' },
      { h: '稳稳待在原处的迷你播放器', p: '小巧、始终置顶、贴边吸附到角落。在 macOS 上，它还能悬浮在全屏应用之上。' },
      { h: '47 个操作，全部可重新绑定', p: '快捷键对应物理按键，任何键盘布局下都能用。J、K、L 的作用正如你所料。' },
      { h: 'HDR、杜比视界，什么都行', p: '由 libmpv 解码，与 mpv 和 IINA 相同：完整的格式支持、硬件解码和 HDR 色调映射。' },
      { h: 'A-B 循环与逐帧', p: '循环播放两个标记之间的片段，也能向前或向后逐帧。' },
      { h: '缩放和平移不跳动', p: '缩放和位置在同一帧里改变，画面不会在两次重绘之间跳动。' },
      { h: '保存当前帧', p: '保存或复制解码出的那一帧本身，HDR 色调映射也一并保留。' },
      { h: '省心的音频', p: '选择输出设备，让忽轻忽响的电影音量均衡，并为每个文件单独保留音频延迟。' },
      { h: '文件夹就是播放队列', p: '下一集会在可取消的倒计时后开始。可以单个文件循环、整个队列循环，或者不循环。' },
      { h: '不留痕迹的文件夹', p: '把文件夹设为私密，它的任何信息都不会被记录或发送到任何地方。没有账号，播放器只报告一件事，而且只报告一次：它被安装了。' },
      { h: '你的 mpv.conf 依然说了算', p: '设置只修改 mpv.conf 中属于它自己的那几行，你手写的选项都会保留。' },
    ],
    spare: '哎呀，这一格得补上。15 除以 2 除不尽，所以在这个宽度下网格会少一格。把窗口拉宽，这个角就会消失。',
  },

  faq: {
    h: '常见问题',
    items: [
      {
        q: 'Frame Player 是什么？',
        a: 'Frame Player 是一款基于 libmpv 的免费开源视频播放器，适用于 Windows 10、Windows 11 和 Apple Silicon Mac。它可以播放本地文件、链接和种子，种子可以边下边播，能投屏到 Chromecast 和 DLNA 电视，还能让多人在同一条时间轴上一起看。',
      },
      {
        q: 'Frame Player 免费吗？',
        a: '免费。Frame Player 以 GPL-3.0 许可证免费开源，无需账号，没有订阅，也没有广告。',
      },
      {
        q: 'Frame Player 能在种子下载完之前播放吗？',
        a: '能。粘贴磁力链接或打开 .torrent 文件，下载的同时就开始播放，播放位置附近的文件块会优先下载。做种默认关闭。',
        more: { href: '/torrent-streaming', label: '种子边下边播的原理' },
      },
      {
        q: 'Frame Player 能投屏到电视吗？',
        a: '能。可以投屏到 Chromecast 等 Google Cast 设备和 DLNA 电视，在 Mac 上还能投到 Apple TV 或支持 AirPlay 的电视。如果电视能直接播放文件，Frame Player 会不经转码直接发送；否则会重新封装文件，并直接复制视频流。',
        more: { href: '/cast-to-tv', label: '投屏到电视' },
      },
      {
        q: 'Frame Player 和 VLC、IINA 有什么不同？',
        a: 'Frame Player 使用 libmpv（mpv 和 IINA 背后的引擎）解码，同时支持 Windows 和 macOS，而 IINA 只支持 macOS。它内置了种子边下边播和一起看，VLC 和 IINA 都没有；它投屏到 Chromecast 和 DLNA 电视时无需转码，而 VLC 只能投屏到 Chromecast，并且要实时转码，IINA 则不支持投屏。',
        more: { href: '/compare/vlc', label: 'Frame Player 与 VLC 对比' },
      },
      {
        q: 'Frame Player 会收集数据吗？',
        a: '没有跟踪，也没有账号。除了检查更新和你自己使用的服务（例如搜索字幕），Frame Player 只会在首次启动时发送一次匿名报告，其中只包含平台信息。Frame Player 2 则在你使用它的日子里每天最多报告一次：版本、操作系统和大致的安装时长，不含标识符，也不包含观看内容。如果程序出错，它会报告出错的代码位置，不含你的文件名。两者都可以在“设置”→“关于”中关闭，那里也会显示最近一次每日报告。',
      },
      {
        q: 'Frame Player 能在 Linux 或 Intel Mac 上运行吗？',
        a: '暂时不能。Frame Player 目前适用于 Windows 10 和 11（x64 和 ARM 处理器均可）以及 Apple Silicon Mac。',
      },
      {
        q: 'Frame Player 和 FramePlayerX 是同一个应用吗？',
        a: '不是。FramePlayerX 是另一款面向 Steam Frame 头显的视频播放器，只是名字相似。Frame Player 是适用于 Windows 和 macOS 的桌面播放器，唯一的官网是 frameplayer.app。',
      },
    ],
  },

  recent: {
    h: '最近更新',
    lede: '版本更新频繁，并且会自动安装。以下是最近几个版本带来的变化。',
    andMore: '另有 {n} 项',
    all: '所有版本',
  },

  stars: {
    label: 'GitHub 星标：',
    give: '点个星标',
    started: '下载已开始',
    ask: '如果喜欢这款播放器，欢迎在 GitHub 上点个星标。',
  },

  final: {
    title: ['随便打开点什么。', '下次从你停下的地方接着看。'],
    copy: '复制',
    copied: '已复制',
    copyWhat: '安装命令',
    notarized: 'macOS 版已通过公证',
    unsigned: 'Windows 版未签名，SmartScreen 会拦截一次',
    star: '喜欢 Frame Player？GitHub 上的星标能让更多人发现它。',
  },

  beta: {
    text: '内部不再有浏览器引擎。测试版可与第\u00a01\u00a0版并存安装，互不影响。',
    open: '了解第\u00a02\u00a0版',
  },

  footer: {
    elsewhere: '相关链接',
    source: '源代码',
    updates: '更新',
    plugins: '插件',
    pluginDocs: '插件文档',
    support: '支持我们',
    docs: '文档',
    license: '许可证',
    guides: '指南',
    allGuides: '全部指南',
    built: '基于 libmpv、FFmpeg 和 librqbit',
    made: '{author} 用 {heart} 制作',
    love: '爱',
  },

  article: {
    breadcrumb: '面包屑导航',
    updated: '更新于 {date}',
    questions: '常见问题',
    readNext: '继续阅读',
    kind: { feature: '功能', guide: '指南', comparison: '对比' },
  },

  guides: {
    title: '指南：视频格式、画面、字幕与投屏 · Frame Player',
    description:
      'Frame Player 的 Windows 和 Mac 使用指南：打不开的文件、HDR 与超分辨率、字幕、投屏到电视、边下边播，以及与其他播放器的对比。',
    h: '指南',
    lede: '播放器能做什么，以及影片播放出问题时怎么解决。每个页面都标有最后一次核对的日期。',
    v2: '第\u00a02\u00a0版',
    topics: {
      features: '功能',
      files: '格式与编解码器',
      picture: '画面',
      subtitles: '字幕与电视',
      compare: '对比',
    },
  },

  updates: {
    title: '更新记录：Frame Player 的所有版本',
    description: 'Frame Player 每个版本的变化，从最新开始：适用于 Windows 和 macOS 的新功能、改进和修复。',
    feedTitle: 'Frame Player 更新',
    h: '更新记录',
    lede: '每个版本的变化，从最新开始。播放器会自动安装更新，所以这里主要记录已经送达的内容。',
    latest: '最新版本：{version}，{date}',
    feed: 'Atom 订阅',
    english: '版本说明以英文撰写。',
  },

  support: {
    title: '支持 Frame Player — 在任何国家都可以捐助',
    description: 'Frame Player 免费且开源。你可以通过 GitHub Sponsors、Patreon、加密货币或俄罗斯银行卡支持它。',
    h: '支持 Frame Player',
    lede: '播放器免费、开源、没有广告。你的支持让它能一直保持这样。',
    whyH: '支持用在哪里',
    why: [
      { t: '安装包签名', d: '让 macOS 版通过公证所需的 Apple 开发者账号，以及 Windows 版的签名。' },
      { t: '服务器', d: '一起看所用的中继服务器，以及片库背后的服务。' },
      { t: '时间', d: '新版本、修复，以及对每个 issue 的回复。' },
    ],
    free: '暂时无法捐助？在 {github} 上点个星标、把播放器推荐给朋友，同样是帮助。',
    news: '作者在 {links} 上分享播放器的动态。',
    ask: '你想怎样付款？',
    tabs: { card: '任何国家的银行卡', ru: '俄罗斯银行卡', crypto: '加密货币' },
    rec: '推荐',
    open: '前往 {name}',
    inTelegram: '或在 Telegram 中打开',
    crypto: '加密货币',
    hints: {
      github: '不收取手续费。可一次性或按月支持，你的名字会出现在 README 中。',
      patreon: '按月订阅，并可收到作者的动态。手续费高于 GitHub。',
      tribute: '通过 Telegram，使用俄罗斯银行卡。',
      cloudtips: '使用银行卡或 SBP，无需注册。',
      crypto: '任何国家都可使用，通过 NOWPayments 支付。',
    },
  },

  notFound: {
    title: '页面不存在 · Frame Player',
    description: '此地址没有任何内容。返回首页，或者下载 Frame Player。',
    h: '跳过头了。',
    lede: '这个地址上一帧也没有。链接可能已经过期、拼写有误，或者指向的内容已经移走了。',
    back: '返回首页',
    download: '下载 Frame Player',
    osd: '没有可播放的内容',
    osdSub: '404：无法打开此地址',
    osdPath: '404：无法打开 /{path}',
    subline: '你确定地址没错吗？',
    skip: '跳到首页',
  },

  llms: {
    summary: [
      '基于 libmpv 的免费开源视频播放器，适用于 Windows 和 macOS。它可以播放本地文件、',
      '链接和磁力链接种子，种子边下边播，无需转码即可把文件投屏到 Chromecast 或 DLNA 电视，',
      '还能让房间里的多人在同一条时间轴上一起看。',
      '可前后逐帧，并保存或复制当前帧。',
    ],
    version: '版本 {version}{released}。许可证：GPL-3.0-or-later。',
    released: '，发布于 {date}',
    platforms: 'Windows 10 和 11（x64 和 ARM64），Apple Silicon 上的 macOS。无需账号，没有跟踪；首次启动时发送一次匿名报告；Frame Player 2 每天发送一次匿名报告，可以关闭。',
    start: '从这里开始',
    home: '[首页]({url})：这款播放器是什么，以及所有功能的简介。',
    v2: '[Frame Player 2 测试版]({url})：下一个版本，原生应用，可与第 1 版并存安装。下面的下载链接是第 1 版。',
    updates: '[更新记录]({url})：每个版本的变化，从最新开始（英文）。',
    guidesPage: '[指南]({url})：全部指南、对比和功能页面，按主题排列。',
    plugins: '[插件]({url})：经过审核的 Frame Player 2 插件，以及如何制作和申请收录。',
    pluginDocs: '编写插件（英文）',
    pluginDocsAll: '[全部插件文档合为一个文件]({url})（英文）',
    downloads: '[下载 Windows 版]({windows}) · [Windows ARM 版]({windowsArm}) · [下载 macOS 版]({macos})：始终是当前版本。',
    features: '功能',
    comparisons: '对比',
    guides: '指南',
    project: '项目',
    source: '[源代码]({url})：Rust、Svelte 和 Go，GPL-3.0-or-later。',
    docs: '[文档]({url})：播放器的内部原理及其原因（英文）。',
    releases: '[发布版本]({url})：每个版本的安装包，说明与 /updates 相同。',
    notes: '说明',
    markdown: '这里的每个页面也提供 Markdown 版本：在地址后加 `.md`，或请求 `text/markdown`。',
    dated: '每个页面都标有最后一次对照播放器核对的日期；引用页面时请一并引用该日期。',
    languages: '其他语言',
    language: '[{name}]({url})',
  },

  markdown: {
    figure: '图：{caption}',
    diagram: '示意图：{caption}',
    note: '注意：',
    source: '来源：{url}',
    updated: '更新于：{date}',
    questions: '常见问题',
  },

  pieceMap: {
    label:
      '一排 48 个文件块。播放位置之前及其后一小段都已在磁盘上；接下来的文件块正在优先下载，再后面的在排队，更远处有一段是之前跳转时下载的，其余的还没有请求。',
    playhead: '播放位置',
    have: '已在磁盘上',
    next: '优先下载',
    soon: '排队等待',
    jump: '之前跳转时下载的',
    none: '尚未请求',
  },

  mock: {
    common: {
      thisFile: '此文件',
      playlist: '播放列表',
      addFile: '添加文件…',
      left: '剩余 {t}',
      peers: '{n} 个用户',
      download: '下载',
      withKey: '{label}（{key}）',
    },
    opener: {
      title: '打开链接',
      prompt: '粘贴链接、磁力链接或 RSS 订阅',
      go: '打开',
    },
    torrent: {
      show: 'Orbital Night',
      season: '第 2 季',
      watched: '已看完',
      seedingOff: '做种已关闭',
    },
    cast: {
      title: '在电视上播放',
      rooms: ['客厅', '厨房', '卧室'],
      asIs: '直接播放',
      prepared: '播放前需先准备',
      checking: '正在检查此设备的连接方式…',
    },
    room: {
      code: '代码',
      seek: '跳转',
      sameFrame: '两边停在同一帧',
      inSync: '已同步',
      you: '你',
      youInitial: '你',
      friend: '小安',
      friendInitials: '安',
      host: '房主',
      joined: '已加入',
      laptop: '笔记本',
      desktop: '台式机',
    },
    subs: {
      line: '你在那里看到的一切，都比你脚下的土地还要古老。',
      title: '字幕',
      off: '关闭',
      find: '搜索字幕…',
      dialog: '搜索字幕',
      search: '搜索',
      exactHint: '按文件本身匹配：同一版本，时间轴无需调整即可使用。',
      downloads: '下载 {n} 次',
      exact: '完全匹配',
    },
    player: {
      skipIntro: '跳过片头',
      audioTrack: '音轨',
      tracks: ['英语', '英语（5.1）', '俄语（配音）'],
      delay: '延迟',
      reset: '重置',
      chapter: '第 2 章',
      chapterName: '晨昏线',
      chapterCamp: '湖畔营地',
    },
    picture: {
      looking: '正在检测黑边…',
      crop: '裁剪',
      auto: '自动',
      none: '无',
      color: '亮度与色彩',
      brightness: '亮度',
      contrast: '对比度',
      saturation: '饱和度',
      gamma: '伽马',
      applyTo: '应用于',
      allFiles: '所有文件',
    },
    upscale: {
      title: '超分辨率',
      off: '关闭',
      video: '视频',
      anime: '动画',
      strong: '强化',
      active: '已启用：画面放大到原尺寸的 2.2 倍',
    },
    catalog: {
      title: '片库',
      posters: ['尘线', '雨季', '夜班', '渡口'],
      year: '{title}（{year}）',
      dubs: '2 种配音',
    },
    start: {
      hint: '将视频文件拖到此处，或点击按钮打开',
      openFile: '打开文件',
      openLink: '打开链接',
      catalog: '片库',
      continue: '继续观看',
      torrents: '种子',
      link: '链接',
      longNight: '漫漫长夜',
      highway: '夜色公路（2023）',
      totality: '日全食全程',
      videos: '9 个视频',
      onDisk: '磁盘上 7.4 GB',
      continueAt: '继续：S02E03，剩余 23:14',
    },
  },

  alt: {
    orionMoon: '阳光下的飞船，远处是月球',
    highwayTrails: '沙漠公路上空的星轨',
    highwayRoad: '夜晚沙漠道路上空的星轨',
    lakeGalaxy: '银河倒映在高山湖泊中',
    lakeTrails: '高山湖泊上空旋转的星轨',
    lakeTent: '高山湖畔一顶亮着灯的帐篷',
    earthAurora: '从轨道上看到的极光下的夜晚地球',
    cometSea: '平静夜海上空低垂的彗星',
    ridgeHiker: '漆黑山脊上银河下的徒步者',
    surfGlow: '夜晚海滩上发光的浪花',
    moonEclipse: '漆黑山脊上方一轮暗红色的月食',
  },

  plugins: {
    title: 'Frame Player 2 插件',
    description: '经过审核的 Frame Player 2 插件：媒体服务器、在线服务、免费影片和片单。',
    h: '插件',
    lede: '为 Frame\u00a0Player\u00a02 扩展片源和片单。插件库中的每个插件都经过人工审核。',
    empty: {
      title: '首批插件即将上线',
      text: '每个插件在收录前都会经过审核。',
    },
    list: {
      title: '已收录',
      all: '全部',
      filter: '类别',
    },
    yours: {
      title: '你的插件',
      text: '用插件工具包制作，然后提交到插件库。',
    },
    can: {
      title: '插件可以做什么',
      items: [
        {
          title: '连接媒体服务器',
          text: '直接在播放器中浏览和播放家里的影音库。',
        },
        {
          title: '打开在线服务',
          text: '通过服务的官方 API 浏览栏目并播放。',
        },
        {
          title: '观看免费影片',
          text: '任何人都可以观看的影片资料库。',
        },
        {
          title: '添加工具',
          text: '为你打开的任何影片添加自己的字幕和章节。',
        },
      ],
      /* Said of the last item: a plugin has no way yet to a film it did not open itself. */
      soon: '即将推出',
      not: '我们不收录提供无授权内容的插件，也不收录绕过付费、登录或地区限制的插件。',
    },
    make: {
      title: '制作自己的插件',
      text: '插件就是几个 Svelte 组件。你只需描述要显示什么，界面由播放器绘制，不用写样式。',
      kit: '打开插件工具包',
      code: '示例插件：用十五行代码加载影片列表并显示为海报',
      result: '在播放器中的效果',
    },
    get: {
      title: '将插件提交到插件库',
      steps: [
        {
          title: '提交申请',
          text: '说明代码在哪里、插件连接到什么，以及用户为什么有权观看这些内容。',
        },
        {
          title: '发布版本',
          text: '申请通过后，在你的仓库中发布版本并附上安装包。',
        },
        {
          title: '提交拉取请求',
          text: '向插件库添加一个文件。我们会从源代码重新构建安装包，并审核代码。',
        },
      ],
      form: '提交申请',
      rules: '收录规则',
      fine: '表单和规则在 GitHub 上，为英文。',
    },
    from: {
      title: '来自 GitHub 的插件',
      warn: '它不在 Frame Player 目录中，我们也没有审核过它。请只安装你信任的插件。',
      text: '播放器会从这个仓库中包含插件的最新发行版获取插件，先显示插件可以做什么，只有在你同意后才会安装。',
      old: '没有反应？这类链接需要 Frame Player 2 beta 108 或更高版本。',
      report: '这个插件有问题？请写信至 {mail}。',
      blocked: '此页面不再安装来自该仓库的插件。',
      none: '安装链接以 GitHub 仓库结尾：{example}',
      docs: '如何制作这样的链接',
      noRelease: '这个仓库还没有包含插件的发行版，因此没有可安装的内容。请在作者发布后再来看看。',
      releases: 'GitHub 上的发行版',
      several: '播放器会选用的这个仓库发行版中有多个插件文件，而播放器只取一个。需要由作者修正该发行版。',
      unusable: '播放器会选用的发行版中的插件文件无法安装：超过 16 MB，或带有播放器无法读取的校验和。需要由作者修正该发行版。',
      missing: 'GitHub 上没有这个仓库，或者它是私有的。',
    },
    wild: {
      title: '非官方插件',
      button: '查看非官方插件',
      warn: '没有人审核过它们，请只安装你信任的插件。',
    },
    complaint: {
      title: '举报插件',
      text: '请写信至 {mail}，说明是哪个插件、有什么问题。如果它违反规则，我们会将它移出插件库。',
    },
    one: {
      back: '所有插件',
      needs: '需要 Frame Player 2。',
      needsLink: '下载',
      note: '播放器会先显示插件可以做什么，只有在你同意后才会安装。',
      /* /plugins/<id>/install: the page that opens the player by itself. */
      go: {
        title: '安装 {name}',
        text: '浏览器会询问是否打开 Frame Player 2。随后播放器会显示插件可以做什么，只有在你同意后才会安装。',
        open: '打开 Frame Player 2',
        none: '还没有 Frame Player 2？',
        page: '插件详情',
      },
      stuck: {
        title: '什么都没有打开？',
        text: '这个按钮会打开 Frame Player 2。如果这台电脑上还没有安装，请先下载，然后再按一次按钮。',
        link: '下载 Frame Player 2',
      },
      shots: { title: '截图', close: '关闭', previous: '上一张截图', next: '下一张截图', count: '（{n}/{all}）' },
      plays: '它播放什么',
      may: '它可以做什么',
      mayNothing: '它不请求任何权限。',
      about: '详细信息',
      author: '作者',
      version: '版本',
      license: '许可证',
      code: '源代码',
      reviewed: '经审核的代码',
      package: '安装包',
      size: '{kb} KB',
      hash: '校验和',
      install: '安装',
      off: '你可以在安装时直接开启它，也可以稍后在插件列表中开启。',
    },
    category: {
      'own-server': '媒体服务器',
      'official-api': '在线服务',
      'public-domain': '免费影片',
      'open-licence': '开放授权',
      tool: '工具',
    },
    group: {
      network: '网络',
      data: '你的数据',
      player: '播放器',
    },
    perm: {
      hosts: '连接到服务器',
      hostsWide: '连接到大量地址',
      userHosts: '连接到你提供的地址，包括本地网络中的地址。每个地址都会单独询问',
      media: '从服务器播放视频并显示图片。仅凭此项，插件自身的代码无法从中读取数据',
      mediaWide: '从大量地址播放视频并显示图片。仅凭此项，插件自身的代码无法从中读取数据',
      secrets: '保存密码或登录令牌',
      playback: '知道你观看了它提供的哪些影片以及看到哪里。对其他影片一无所知',
      storage: '在此电脑上保存自己的设置',
      synced: '将部分设置标记为在你的设备间共享。目前它们仍只保存在此电脑上',
      open: '在你按下它的按钮时开始播放',
      catalog: '在你按下它的按钮时，在播放器的片库中打开影片',
      toast: '显示简短提示',
      image: '处理它已加载的图片',
      browser: '在你按下它的按钮时，在浏览器中打开网页',
    },
    by: '作者：{author}',
  },

  /* The version 2 beta's page. The interface's words are the application's
     own `zh` (origin/v2); `mock` is held to it by i18n/app-v2.ts. Version 1
     and 2 are 第 1 版 / 第 2 版, the beta 测试版. The headline's words are
     separated by spaces only for the animation: Chinese prints them with
     nothing between (`headlineGap`). */
  v2: {
    meta: {
      title: 'Frame Player 2 测试版',
      searchTitle: 'Frame Player 2 测试版 · Windows 和 Mac 原生视频播放器',
      description:
        'Frame Player 2 是一款适用于 Windows 和 macOS 的免费开源视频播放器，如今是原生应用，内部不再有' +
        '浏览器引擎：玻璃能看见身后的电影，菜单可以伸出窗口，没有章节也能跳过片头。测试版可与第\u00a01\u00a0版并存安装。',
      imageAlt: 'Frame Player 2 测试版：同一款播放器，每个像素都是新的。如今是原生应用，内部不再有浏览器引擎。',
    },

    nav: {
      chip: '测试版',
      sections: '页面导航',
      native: '原生',
      look: '外观',
      glass: '玻璃',
      window: '窗口',
      plugins: '插件',
      beside: '与第\u00a01\u00a0版并存',
      cta: '获取测试版',
      download: '下载',
    },

    collab: 'Frame Player，基于 Skathi 打造',

    hero: {
      headline: '同一款 播放器，|每个像素 都是新的。',
      headlineGap: '',
      lede:
        'Frame Player 2 可在 Windows 和 macOS 上播放文件、链接和种子。如今它是原生应用，内部不再有浏览' +
        '器引擎：玻璃能看见身后的电影，菜单可以伸出窗口边缘，在 Windows 上暂停时的处理器占用不到原来的十分之一。',
      imac: '暗室里的一台 iMac。Frame Player 2 正在播放太阳的特写，屏幕的光洒在墙上和下方的支架上。',
      under: '还是同一个 mpv，设置和历史记录也都一样。',
    },

    download: {
      windows: 'Windows 测试版',
      macos: 'macOS 测试版',
      windowsShort: 'Windows',
      macosShort: 'macOS',
      get: 'Frame Player 适用于 Windows 和 macOS。也可以在这里下载：{links}。',
      listSep: '、',
      send: '把链接发送到我的电脑',
      copied: '链接已复制',
      portable: 'Windows 便携版（.zip）',
      facts: ['免费开源'],
    },

    bench: {
      title: '如今是原生应用，内部没有浏览器。',
      lede: '第\u00a01\u00a0版在播放器旁边一直运行着一个浏览器引擎及其辅助进程。第\u00a02\u00a0版只有一个进程，由它同时绘制电影和界面。它因此更轻，下面展示的这些功能也因此成为可能。',
      measuredOn: '测试平台',
      windows: 'Windows',
      macos: 'macOS',
      bigWindows: { n: '10', unit: '倍', text: '无播放时更省处理器' },
      bigMacos: { n: '27', unit: '%', text: '4K 电影全屏播放时，处理器占用更低' },
      cpuIdle: '处理器，开始界面',
      cpuPlay: '处理器，播放中',
      memIdle: '内存，开始界面',
      memPlay: '内存，播放中',
      noFile: '未打开文件',
      fullscreen4k: '4K，全屏',
      v1: '第\u00a01\u00a0版',
      v2: '第\u00a02\u00a0版',
      vsTitle: '和你已有的播放器相比',
      vsText: '4K 电影全屏播放时的处理器占用，包含系统绘制窗口的开销。越低越轻。',
      mpvHardware: 'mpv，硬件解码',
      mpvInstalled: 'mpv，默认设置',
      software: '软件解码',
      noteWindows:
        'Windows 11，Ryzen 7 9800X3D 搭配 RTX 5080，4K 240 Hz 显示器。Frame Player 2 测试版 94 对比 1.52.0，' +
        '2026 年 12 月 12 日两次测试的平均值。',
      noteMacos:
        'macOS 26，搭载 M3 Max 的 MacBook Pro。Frame Player 2 测试版 94 对比 1.53.1，2026 年 12 月 12 日两次测试的平均值。' +
        '在小窗口中，两个版本的处理器占用大致相同，第\u00a02\u00a0版的内存略多：同一部电影 1,090 MB 对比 936 MB。',
      note:
        '{system}处理器占用包含系统绘制窗口的开销，“播放中”指全屏播放 4K HEVC 电影。其他播放器均使用默认设置，在同一台机器上播放' +
        '同一部电影，其中一行 mpv 开启了硬件解码。首次打开文件时，两个版本的 Frame Player 都会花一两分钟生成进度条预览；' +
        '这里的数据是在那之后测得的。',
    },

    skip: {
      title: '没有章节，也能跳过片头和片尾。',
      lede: '播放器会把一集的声音和相邻的一集对比：重复的片段就是片头和片尾。文件里不需要有章节。放心跳过吧，人生苦短。',
      roles: ['编剧', '导演', '摄影指导', '作曲', '剪辑', '美术指导', '音效'],
      /* Invented people, one per role above: Lorem Ipsum and trade jokes. */
      names: ['罗伦·伊普森', '多洛·西塔梅', '甄模糊', '哆来咪', '简一刀', '贾布景', '莫出声'],
      /* The series' own title card at the start of an episode. */
      episode: '第 {n} 集',
      how: '两集里相同的声音',
      howLabel:
        '两集的声音，画成上下两排竖条。两集的开头附近和结尾附近，各有一段形状完全相同的声音：播放器把它们标为片头和片尾，' +
        '它们在两集中的时间各不相同。',
      intro: '片头',
      credits: '片尾',
      points: [
        '**无需动手。** 开启“自动连播下一个文件”后，“下一集”会倒数五秒，然后接着播放。',
        '**片头也一样。** 在“播放”中开启“自动跳过片头”。',
        '**看完就算看完。** 停在片尾的一集会算作已看完。',
      ],
      cap: '适用于完整保存在你电脑上的剧集，相关信息不会发送到任何地方。已经标出片头和片尾的章节会直接使用。',
    },

    escape: {
      title: '菜单终于逃出窗口了。',
      lede: '菜单现在有了自己的窗口：无论播放器多小，它都可以超出边缘打开，和其他原生应用一样，设置也不再拥挤。有些用户对此的呼声可谓震耳欲聋。',
    },

    mini: {
      title: '迷你播放器，脾气不小。',
      lede: '它悬浮在你的工作窗口上方。双指捏合即可调整大小，向上拖动就能精确到秒地跳转，设置会在旁边的独立窗口中打开。',
      half: '半个屏幕',
      steps: [
        { where: 'Mac', title: '捏合放大', text: '双指可以把它放大到半个屏幕，而且它会留在原来的角落。' },
        { where: 'Mac 和 Windows', title: '精确到秒的跳转', text: '按住进度条向上拖：指针越高，跳转越精细。' },
        { where: 'Mac 和 Windows', title: '设置在旁边打开', text: '以完整尺寸在独立窗口中打开。' },
      ],
    },

    float: {
      title: '控制栏，丢哪儿算哪儿。',
      lede:
        '除了横跨窗口的控制栏，第\u00a02\u00a0版还有悬浮控制栏：一个位于窗口中间的小面板，可以拖到画面上的任何位置，' +
        '就像 IINA 或 Infuse 那样。',
      bar: '控制栏。可以拖动，也可以用方向键移动；按 Home 键归位。',
      try: '试试看：按住控制栏的空白处拖动。双击即可归位。',
      points: [
        '**放在哪里就留在哪里。** 位置在重新启动后仍会保留，窗口和全屏时都一样。靠在边缘时，无论窗口多大，控制栏都会贴着那条边。',
        '**自动吸附到中间。** 靠近窗口中线和底部的原位时会吸附过去，支持触感反馈的触控板还会轻轻一震。',
        '**一步归位。** 双击控制栏的空白处，或在右键菜单中选择“{putBack}”。',
        '**字幕会让开。** 控制栏位于窗口下部时，字幕会移到它的上方。',
      ],
      cap: '开启方法：{settings} → {appearance} → {barWidth} → {floating}；或在首次启动的初始设置中，在“{barWidth}”一行选择“{floating}”。',
    },

    upscale: {
      title: '超分辨率：480p 也要有尊严。',
      lede: '让低分辨率视频在大屏幕上更清晰。播放器可以使用 NVIDIA、Intel 和 Apple 的超分辨率，也可以使用自带的神经网络，并且只列出你的电脑支持的那些。',
      points: [
        '**RTX、Intel、Apple。** Windows 上支持 NVIDIA 和 Intel 显卡。Mac 上支持搭载 macOS 26 的 Apple 芯片，用于标清视频。',
        '**“视频”。** 用神经网络为电影和剧集去噪、锐化。',
        '**“动画”。** 让手绘线条保持清晰。',
      ],
    },

    look: {
      title: '先选个外观，再反悔也行。',
      lede: '首次启动时，播放器上会打开一个简短的初始设置，每个选择都能立即看到效果。在下面试试吧。',
      sheet: '这个面板周围播放器的外观',
      cap: '这些都可以稍后在“设置”的“外观”中更改。',
      points: [
        '**在电影上直接调。** 设置中的“{live}”会在正在播放的画面上打开一个面板，每次改动都立即可见。不喜欢？一键恢复原样。',
        '**圆角彼此呼应。** 顶部的玻璃块和控制栏围绕同一个圆心取圆角，在 Mac 上窗口本身也一样。一个滑块同时调整它们，也可以分别设置。',
        '**标题放哪儿，随你。** 顶部、控制栏中，或两处都显示。',
      ],
    },

    glass: {
      title: '这块玻璃，知道身后有什么。',
      lede: '电影和界面是一起绘制的，所以控制栏和标题是真正的磨砂玻璃：它们模糊的正是身后的那一帧画面，并随画面变化。',
      points: [
        '**顶部不再压暗。** 标题和播放器名称各自待在一小块玻璃上，中间的画面保持原有的亮度。',
        '**只取画面。** 宽银幕电影的黑边永远不会糊进玻璃里。',
        '**白色依然是白色。** 控制栏下方的字幕保持原本的颜色。',
        '**按钮始终清晰。** 图标后面的亮斑只会被压暗到刚好合适。',
      ],
    },

    hdr: {
      title: '画面刺眼，控制栏淡定。',
      lede: 'HDR 电影可能比上面的界面还亮。第\u00a02\u00a0版给控制栏更浓的底色和更亮的文字，让它始终易于辨认。',
      old: '普通的控制栏',
      new: 'Frame Player 2 的控制栏',
    },

    motion: {
      title: '窗口跟得上你的手。',
      lede: '调整大小或切换全屏：窗口、画面和控制栏动作一致，电影继续播放。',
      cards: [
        { where: 'Mac 和 Windows', title: '一个流畅动作进入全屏', text: '没有黑屏闪烁，也没有画面冻结。' },
        { where: 'Mac', title: '边播放边调整大小', text: '拖动边缘，画面以新尺寸继续播放，不会卡顿。' },
        { where: 'Mac 和 Windows', title: '窗口随画面比例变形', text: '选择 4:3 或 2.35:1，窗口随之变形，拖动时也保持这个比例。' },
      ],
    },

    plugins: {
      title: '你的片源，就在播放器里。',
      lede: '连接自己的影音库或外部内容源。插件会在播放器中添加一个栏目，外观和操作都与内置功能一样。',
      source: {
        title: '自己的片源',
        text: '例如家里的 Jellyfin 服务器。登录一次，所有影片就都在播放器里。',
      },
      lists: {
        title: '片单与评分',
        text: '来自你常用网站的推荐和评分。',
      },
      ask: {
        title: '权限由你决定',
        text: '插件无法读取你的文件和观看历史。',
      },
      kit: {
        title: '面向开发者和 AI 智能体的插件工具包',
        text: '制作插件所需的一切。',
        items: [
          {
            title: '智能体说明',
            text: '把链接发给智能体，它就能开始工作',
          },
          {
            title: '参考文档',
            text: '全部界面元素和 API',
          },
          {
            title: '现成示例',
            text: '媒体服务器和影片目录',
          },
          {
            title: '检查与构建',
            text: '所需命令均已附带',
          },
        ],
        open: '打开插件工具包',
      },
      catalog: {
        title: '插件库',
        text: '每个插件都经过人工审核。',
        open: '打开插件库',
      },
      credit: 'Jellyfin 标志：',
    },

    grid: {
      title: '窗口是新的，Bug 也是。',
      lede: '遇到 Bug，可以直接在播放器里一键报告。下面是其余的：还有哪些新东西，哪些一直都在。',
      cells: [
        { title: '第\u00a01\u00a0版的所有功能', text: '种子、RSS、片库、投屏、一起看、字幕搜索和网页链接。' },
        { title: '电视播不了这个文件', text: '播放器会在你观看时为它转换视频。' },
        { title: '控制栏上不压任何东西', text: '按钮、菜单、提示和字幕永远不会遮住控制栏。' },
        { title: '进度条预览，默认开启', text: '无需设置。HDR 电影以 HDR 预览，链接也有预览。' },
        { title: '不播放时很安静', text: '视频引擎和种子客户端只在需要时运行。电池会感受到的。' },
        { title: '自动更新', text: '在后台下载，退出时安装。' },
        { title: '在播放器里报告问题', text: '一个按钮，无需 GitHub 账号。个人信息会先被移除。' },
        { title: '历史记录一起带过来', text: '测试版会从第\u00a01\u00a0版导入你的历史记录、设置、快捷键和字幕字体。' },
      ],
      blazing: {
        title: '快·到·飞·起',
        said: '快到飞起',
        text: '由 Skathi 驱动，这是一个由兽迷打造的原生界面框架。我们测过了：尾巴对帧时间的影响是零毫秒。',
      },
    },

    beside: {
      title: '新版来了，旧版不用分手。',
      lede: 'Frame Player 2 是一个独立的应用，有自己的设置和历史记录。第\u00a01\u00a0版保持原样，你想用多久就用多久。',
      checks: [
        '导入只是复制：第\u00a01\u00a0版的任何内容都不会被更改或删除',
        '已下载的种子暂时保留在第\u00a01\u00a0版中',
        '在你另作选择之前，文件仍然用第\u00a01\u00a0版打开',
        '想回去，退出第\u00a02\u00a0版即可。想移除它，像删除其他应用一样删除即可',
      ],
    },

    sky: {
      title: '再点亮一颗星',
      lede: '这里的每一点星光，都是项目在 GitHub 上的一个星标。它们让更多人发现 Frame Player。',
    },
    final: {
      title: '下载测试版吧，它不咬人。',
    },

    footer: {
      about: '一款适用于 Windows 和 macOS 的免费开源视频播放器。第\u00a02\u00a0版正处于测试阶段。',
      beta: '测试版',
      v1: '第\u00a01\u00a0版',
      home: '首页',
      updates: '更新',
      project: '项目',
      source: '源代码',
      report: '报告问题',
      discord: 'Discord 社区',
      free: '免费开源',
      builtOn: '基于 mpv 和 Skathi',
    },

    files: {
      corona: 'Corona 2026 2160p HDR10',
      nightShift4: 'Night Shift S01E04 1080p',
      nightShiftFile4: 'Night.Shift.S01E04',
      nightShiftFile5: 'Night.Shift.S01E05',
      nightSide: 'Night Side 2022 2160p',
      nightWalkers: 'Night Walkers 2024 2160p',
      nightShore: 'Night Shore 2011 480p',
      glowingTide: 'Glowing Tide',
    },

    fmt: {
      percent: '{n}%',
      megabytes: '{n} MB',
      left: '−{t}',
    },

    mock: {
      menu: {
        file: '文件',
        frame: '帧',
        playback: '播放',
        geometry: '尺寸与旋转',
        picture: '画面',
        repeatOff: '循环：关闭',
        prevChapter: '上一章节',
        nextChapter: '下一章节',
        leveling: '音量均衡',
        speed: '倍速',
        fullscreen: '全屏',
        mini: '迷你播放器',
        window: '窗口',
        together: '一起看…',
        settings: '设置…',
        about: '关于 Frame Player 2',
      },
      setup: {
        windowTitle: 'Frame Player 2 初始设置',
        title: '外观',
        theme: '主题',
        glass: '玻璃',
        matte: '磨砂',
        minimal: '极简',
        auto: '自动',
        reset: '恢复自动',
        system: '跟随系统',
        accent: '强调色',
        violet: '紫色',
        orange: '赤陶色',
        blue: '蓝色',
        cyan: '青色',
        emerald: '翠绿',
        red: '红色',
        fuchsia: '品红',
        white: '白色',
        skip: '跳过',
        next: '下一步',
      },
      bar: {
        chapter: '第 {n} 章',
      },
      float: {
        barWidth: '控制栏宽度',
        floating: '悬浮',
        full: '全宽',
        compact: '紧凑控制栏',
        compactOn: '开',
        compactOff: '关',
        putBack: '控制栏归位',
      },
      skip: {
        nextEpisode: '下一集',
        nextIn: '{action}（{seconds} 秒后）',
        watchCredits: '观看片尾',
      },
      upscale: {
        title: '超分辨率',
        off: '关闭',
        video: '视频',
        anime: '动画',
        rtx: 'RTX',
        rtxOn: 'RTX ON',
        rtxOff: 'RTX OFF',
        rtxNote: '由 NVIDIA 驱动完成；强度在 NVIDIA App 中设置',
        apple: 'Apple',
        appleNote: '由 macOS（VideoToolbox）完成',
      },
      settings: {
        title: '设置',
        search: '搜索',
        player: '播放器',
        media: '媒体',
        sources: '来源',
        more: '更多',
        general: '常规',
        appearance: '外观',
        live: '在视频上调整',
        playback: '播放',
        video: '视频',
        audio: '音频',
        subtitles: '字幕',
        torrents: '种子',
        tv: '投屏',
        plugins: '插件',
        keys: '操作',
        history: '历史记录',
        about: '关于',
        window: '窗口',
        remember: '记住大小和位置',
        fit: '窗口适应视频',
        fitOff: '关闭',
        fitShape: '比例',
        fitSize: '尺寸',
        onTop: '始终置顶',
        snap: '迷你播放器贴边吸附',
        newWindow: '每个文件在新窗口中打开',
        newWindowHint: '播放影片时双击打开的文件会在旁边的独立窗口中打开。在该窗口中更改的设置和历史记录会保留；已打开的窗口在下次启动时才会采用更改后的设置。',
        files: '文件',
        defaultApp: '用 Frame Player 2 打开视频',
        defaultAppIs: '默认',
        alsoAudio: '同时包括音频',
        alsoAudioHint: 'mp3、flac、m4a 等音频文件也用此播放器打开。',
        interface: '界面',
        language: '界面语言',
        fitHint: '“比例”会保持窗口面积不变，并让窗口形状与画面一致。“尺寸”会像 mpv 那样按视频分辨率打开窗口，但不超过屏幕大小。无论哪种方式，调整窗口大小时都会保持该形状。',
        fsSpace: '在单独的空间中全屏',
        fsSpaceHint: 'macOS 的默认方式：窗口移到自己的空间，进入全屏时画面会停顿一瞬间。关闭后，窗口在当前空间铺满屏幕。',
      },
      seek: {
        preciseHint: '向上拖动可精确跳转',
      },
      plugin: {
        connect: '登录服务器',
        address: '服务器地址',
        user: '用户名',
        guest: '访客',
        password: '密码',
        signIn: '登录',
        resume: '继续观看',
        films: '影片',
        ranked: [
          {
            title: '渡口',
            about: '2025，剧情',
            score: '8.9',
          },
          {
            title: '海上彗星',
            about: '2025，科幻',
            score: '8.6',
          },
          {
            title: '夜班',
            about: '2024，惊悚',
            score: '8.1',
          },
          {
            title: '极光',
            about: '2025，纪录片',
            score: '7.4',
          },
        ],
        started: [
          '最后一束光',
          '远方信号',
          '漫长的山脊',
        ],
        app: {
          optional: '可选',
        },
      },
    },
  },
}
