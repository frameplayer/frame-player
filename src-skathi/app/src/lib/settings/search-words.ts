/**
 * Other names a settings row is looked for by: what a viewer calls it, against what its label says ("gpu" for the
 * graphics card). Never shown, so not in the dictionaries. `en` is found in every language of the interface: these are
 * the abbreviations and the terms people type anywhere. `ru` and `zh` only in their own.
 *
 * A word is found from its beginning. The first `en` word, typed whole, puts the row before the others that have it.
 */

import type { Locale, MessageKey } from '$lib/i18n.svelte';

export type SearchWords = Partial<Record<Locale, string>>;

export const SEARCH_WORDS: Partial<Record<MessageKey, SearchWords>> = {
  // General
  'set.language': { en: 'locale translation russian english chinese localization', ru: 'перевод локализация русский английский китайский русификатор', zh: '翻译 中文 英语 俄语 简体中文 英文 汉化' },
  'ctx.win_remember': { en: 'restore geometry save', ru: 'восстанавливать восстановить сохранять', zh: '恢复 尺寸 记忆 窗口大小' },
  'ctx.win_fit': { en: 'resize aspect ratio black bars fit autofit', ru: 'соотношение сторон черные полосы подгонять авторазмер подогнать', zh: '宽高比 黑边 自动缩放 自适应 原始尺寸' },
  'ctx.win_ontop': { en: 'pin topmost float ontop', ru: 'закрепить поверх плавающее всегда', zh: '固定 悬浮 浮窗' },
  'ctx.win_snap': { en: 'magnet pip picture-in-picture corners stick', ru: 'магнит картинка в картинке пип края примагничивание углы', zh: '画中画 磁吸 靠边 小窗' },
  'set.fs_mask': { en: 'full screen flicker flash transition', ru: 'полноэкранный мерцание фулскрин вспышка мигание', zh: '闪烁 黑屏 闪屏' },
  'set.fs_space': { en: 'full screen desktop mission control native spaces', ru: 'полноэкранный рабочий стол фулскрин нативный спейс', zh: '桌面 原生 调度中心' },
  'set.new_window': { en: 'multiple instances separate windows', ru: 'несколько окон копий одновременно экземпляры', zh: '多开 多窗口 单实例' },
  'set.default_app': { en: 'default player file association associations extensions mkv mp4', ru: 'по умолчанию ассоциации расширения привязка форматы', zh: '默认 关联 打开方式 文件类型 扩展名 默认播放器' },
  'set.default_app_audio': { en: 'default player music mp3 flac association songs wav', ru: 'по умолчанию музыка ассоциации песни привязка', zh: '默认 音乐 关联 歌曲' },
  'set.handler': { en: 'default portable associations', ru: 'по умолчанию ассоциации портативная портабл', zh: '默认 便携版 关联 绿色版' },
  'set.onboarding_again': { en: 'onboarding setup wizard tour tutorial welcome walkthrough', ru: 'онбординг мастер обучение приветствие', zh: '引导 向导 教程 首次启动 新手 欢迎' },
  'set.import_v1': { en: 'import migrate transfer migration v1 fp1', ru: 'импорт перенос миграция старая', zh: '导入 迁移 旧版 转移' },
  'look.live': { en: 'live customize', ru: 'оформление вживую' },

  // Appearance
  'look.theme': { en: 'skin style design blur transparent frosted', ru: 'скин стиль дизайн оформление прозрачность размытие блюр', zh: '皮肤 外观 透明 模糊 磨砂' },
  'look.accent': { en: 'color colour highlight purple green pink palette', ru: 'цвет подсветка зеленый розовый палитра', zh: '颜色 主色 主题色 配色' },
  'look.rounding': { en: 'radius square rounding sharp', ru: 'радиус закругление квадратные округление', zh: '半径 直角 弧度' },
  'look.bar': { en: 'osc toolbar controls blur transparent', ru: 'контролы тулбар прозрачность размытие бар блюр нижняя', zh: '工具栏 透明 模糊 播放栏 底栏' },
  'look.width': { en: 'osc size', ru: 'размер растянуть', zh: '大小 通栏' },
  'look.compact': { en: 'small osc slim thin', ru: 'маленькая узкая тонкая', zh: '小 精简 窄' },
  'look.transport': { en: 'play pause position layout transport alignment', ru: 'пауза воспроизведение расположение плей выравнивание', zh: '播放 暂停 位置 对齐' },
  'look.title': { en: 'filename name titlebar header', ru: 'имя файла заголовок шапка', zh: '文件名 标题 片名 标题栏' },
  'look.title_align': { en: 'titlebar', ru: 'заголовок', zh: '左对齐 片名' },
  'look.winbuttons': { en: 'minimize maximize close traffic lights', ru: 'свернуть развернуть закрыть крестик светофор', zh: '最小化 最大化 关闭 红绿灯' },
  'look.preview': { en: 'thumbnail storyboard hover scrub timeline', ru: 'миниатюра наведение предпросмотр таймлайн', zh: '缩略图 悬停 时间轴 预览位置' },
  'look.preview_text': { en: 'timestamp preview', ru: 'таймкод превью', zh: '预览 单行' },
  'set.glass_rim': { en: 'refraction rainbow rim glow', ru: 'радуга', zh: '彩虹 彩边' },
  'set.autohide': { en: 'autohide osc disappear auto-hide', ru: 'автоскрытие автоматически прятать убирать скрыть', zh: '自动隐藏 消失 一直显示' },
  'set.hide_delay': { en: 'timeout delay seconds autohide idle', ru: 'задержка таймаут секунды автоскрытие бездействие', zh: '延迟 秒 自动隐藏 等待时间 超时' },
  'set.fade': { en: 'fade transition speed instant', ru: 'затухание плавность появление скорость исчезновение мгновенно', zh: '淡入 淡出 速度 渐隐 渐显 过渡' },
  'set.fade_mini': { en: 'fade animation pip transition picture-in-picture', ru: 'анимация затухание пип плавность', zh: '动画 画中画 小窗 淡出 淡入' },
  'set.cursor_hide': { en: 'mouse pointer autohide arrow', ru: 'мышь указатель автоскрытие стрелка мышка скрыть', zh: '鼠标 指针 箭头 隐藏光标' },
  'set.pause_shows_bar': { en: 'spacebar osc', ru: 'пробел всплывает', zh: '空格 键盘 弹出' },
  'set.bar_on_open': { en: 'appear osc', ru: 'старт всплывает', zh: '弹出 自动显示' },
  'set.bar_icons': { en: 'buttons', ru: 'значки кнопки', zh: '按钮 空心 线框' },
  'set.seekbar_thickness': { en: 'timeline progress bar height slider scrubber', ru: 'таймлайн ползунок прогресс высота прогрессбар бегунок шкала', zh: '时间轴 高度 滑块 变粗' },
  'set.time_left': { en: 'remaining duration countdown minus', ru: 'осталось длительность обратный отсчет минус', zh: '时长 倒计时 负数' },
  'set.font': { en: 'font', ru: 'буквы', zh: '界面字体' },
  'set.digits': { en: 'numbers font numerals monospace', ru: 'числа таймкод моноширинный', zh: '数字 计时 等宽' },
  'set.home_layout': { en: 'start screen homepage', ru: 'стартовый экран домашний начальный', zh: '开始 布局 首页 启动页 主页布局' },
  'set.black_ground': { en: 'oled dark amoled trueblack darkmode mode', ru: 'олед темный темная тема амолед', zh: '深色 暗色 黑色 真黑 暗黑模式 深色模式' },
  'set.seen_limit': { en: 'recents history number limit max', ru: 'недавние история количество лимит максимум', zh: '历史 数量 上限 条数' },
  'set.home_folders': { en: 'directory library filter recents', ru: 'библиотека фильтр недавние', zh: '目录 媒体库 筛选 过滤' },
  'covers.setting': { en: 'posters artwork tmdb scrape', ru: 'постеры метаданные', zh: '海报 刮削 电影信息' },
  'set.holiday_hat': { en: 'christmas new year santa xmas festive seasonal', ru: 'рождество новый год шапка санта праздник', zh: '圣诞 新年 节日装饰 彩蛋' },

  // Controls
  'set.preset': { en: 'preset vlc iina potplayer mpc quicktime shortcuts keymap hotkeys', ru: 'пресет раскладка хоткеи', zh: '预设 快捷键 键位' },
  'set.video_click': { en: 'mouse double-click tap single lmb dblclick', ru: 'мышь щелчок двойное нажатие даблклик лкм удержание', zh: '鼠标 双击 单击 左键 长按' },
  'set.pinch': { en: 'gesture touchpad zoom magnify', ru: 'жест тачпад зум приближение', zh: '手势 触控板 缩放 放大 缩小' },
  'set.wheel': { en: 'scroll scrollwheel', ru: 'скролл прокрутка колесико', zh: '滚动 滑轮' },
  'set.wheel_step': { en: 'scroll rewind seconds jump skip', ru: 'скролл прокрутка шаг секунды колесиком', zh: '滚动 快退 秒 滚轮快进' },
  'set.speed_wheel': { en: 'scroll playback rate modifier', ru: 'скролл прокрутка ускорение модификатор замедление колесико', zh: '滚动 倍速 加速 减速' },
  'set.wheel_sens_y': { en: 'scroll speed', ru: 'скролл прокрутка скорость колесико', zh: '滚动 速度 上下 垂直' },
  'set.wheel_sens_x': { en: 'scroll speed swipe', ru: 'скролл прокрутка скорость свайп', zh: '滚动 速度 左右 水平' },
  'set.wheel_reverse_y': { en: 'invert natural scroll scrolling direction flip opposite', ru: 'скролл прокрутка направление обратный инверсия', zh: '反转 自然 滚动 方向 上下 反向 垂直 反转滚轮' },
  'set.wheel_reverse_x': { en: 'invert natural scroll scrolling direction swipe flip', ru: 'скролл прокрутка направление обратный свайп инверсия', zh: '反转 自然 滚动 方向 左右 反向 水平' },

  // Playback
  'set.seek_short': { en: 'arrows rewind forward skip seconds jump interval keys', ru: 'стрелки промотка вперед назад секунды интервал перемотка', zh: '方向键 快进 快退 秒 前进 后退 快进秒数' },
  'set.seek_long': { en: 'arrows rewind forward skip seconds jump interval large keys', ru: 'стрелки промотка вперед назад секунды интервал большой перемотка', zh: '方向键 快进 快退 秒 大幅 间隔' },
  'set.precise_window': { en: 'fine scrubbing accurate drag slow timeline', ru: 'таймлайн медленная промотка ползунок', zh: '精细 微调' },
  'set.precise_mini': { en: 'fine scrubbing accurate pip drag slow', ru: 'таймлайн медленная пип промотка', zh: '精细 小窗 微调' },
  'vset.fast_backstep': { en: 'previous reverse backward frame-by-frame', ru: 'предыдущий кадр покадрово', zh: '上一帧 逐帧 倒退 退帧 单帧' },
  'look.drag_preview': { en: 'thumbnail scrubbing seekbar storyboard', ru: 'миниатюра предпросмотр ползунок таймлайн', zh: '缩略图 拖拽' },
  'set.thumb_exact': { en: 'thumbnail keyframe accurate hover precise', ru: 'миниатюра ключевой предпросмотр наведение', zh: '缩略图 关键帧 悬停 精准' },
  'set.thumb_wait': { en: 'thumbnail timeout delay', ru: 'миниатюра задержка таймаут', zh: '缩略图 延迟 超时' },
  'set.queue': { en: 'playlist directory episodes autoload autoplay', ru: 'плейлист серии список', zh: '播放列表 剧集 自动添加 同目录' },
  'set.autoadvance': { en: 'autoplay playlist episode continue series', ru: 'автовоспроизведение автоплей плейлист серия следующая подряд автопереключение сериал', zh: '自动播放 连播 下一集 自动下一集 自动切换' },
  'set.skip_intro': { en: 'skip opening op previously autoskip', ru: 'пропустить опенинг вступление интро скип рекап автопропуск пропуск заставки', zh: '跳过 片头 前情回顾 自动跳过片头 跳过片头' },
  'set.keep_first_intro': { en: 'skip opening pilot', ru: 'опенинг вступление интро пилот', zh: '片头 首集 第一话' },
  'set.skip_credits': { en: 'skip ending outro ed autoskip post-credits', ru: 'пропустить эндинг концовка скип аутро автопропуск пропуск титров', zh: '跳过 片尾 演职员表 自动跳过片尾 跳过片尾' },
  'set.skip_over_network': { en: 'skip intro internet online ending', ru: 'опенинг интро интернет эндинг', zh: '跳过 在线 联网 识别' },
  'set.skip_databases': { en: 'skip aniskip introdb anime online community timestamps', ru: 'опенинг интро аниме эндинг таймкоды', zh: '跳过 动漫 数据库 社区 时间戳' },

  // Video
  'vset.hdr': { en: 'hdr10 dolby vision dv hlg high dynamic range', ru: 'долби хдр', zh: '杜比 高动态 直出' },
  'vset.tonemap': { en: 'tonemapping hdr10 dolby vision washed clipping', ru: 'долби тонмапинг пересвет тусклый', zh: '杜比 过曝 发灰 泛白' },
  'vset.interp': { en: 'interpolation fps judder smooth motion', ru: 'интерполяция плавность фпс уплавнялка рывки дергается', zh: '流畅 帧率 补帧 插帧 抖动' },
  'vset.sdr_color': { en: 'colour gamma bt.1886 srgb icc profile washed', ru: 'гамма профиль блеклый тусклый цветопередача', zh: '颜色 伽马 发灰 偏色' },
  'adj.brightness': { en: 'picture dark light dim', ru: 'светлее темнее осветлить затемнить темно', zh: '变暗 变亮 提亮 调暗' },
  'adj.contrast': { zh: '反差' },
  'adj.saturation': { en: 'colour vibrance vivid', ru: 'сочность блеклый чб', zh: '鲜艳 浓淡 黑白' },
  'adj.gamma': { en: 'midtones shadows', ru: 'полутона тени', zh: '伽玛 中间调 暗部' },
  'adj.hue': { en: 'tint colour', ru: 'тон', zh: '色调 偏色' },
  'vset.hwdec': { en: 'hwdec hw sw gpu cpu hardware acceleration videotoolbox d3d11va nvdec dxva2 vaapi codec lag stutter', ru: 'аппаратное ускорение декодер аппаратка кодек тормозит лаги', zh: '硬件加速 硬解 软解 解码器 软件解码 硬件解码 卡顿' },
  'set.gpu': { en: 'gpu video card adapter nvidia geforce amd radeon intel integrated discrete igpu dgpu', ru: 'гпу графический встроенная дискретная видюха встройка дискретка', zh: '图形 独显 核显 集显 独立显卡 集成显卡 英伟达' },
  'set.play_priority': { en: 'cpu process performance lag stutter choppy', ru: 'процессор процесс производительность тормозит лаги фризы подвисает', zh: '进程 性能 卡顿 掉帧' },
  'vset.quality': { en: 'youtube yt-dlp ytdl resolution stream 1080p 1440p 2160p 4k 720p', ru: 'ютуб разрешение стрим ютюб поток', zh: '分辨率 清晰度 画质 超清 油管' },

  // Audio
  'vset.device': { en: 'speakers headphones sound card bluetooth hdmi headset airpods dac', ru: 'колонки динамики наушники звуковая карта аудиовыход блютуз гарнитура цап', zh: '扬声器 耳机 声卡 音箱 喇叭 蓝牙耳机' },
  'vset.spdif': { en: 'passthrough dolby atmos dts ac3 eac3 truehd avr hdmi surround spdif soundbar optical', ru: 'проброс долби атмос битстрим саундбар оптика', zh: '直通 源码 杜比 全景声 透传 回音壁 光纤' },
  'set.amplify': { en: 'boost louder amplify gain 200', ru: 'усиление громче тихий звук буст прибавить максимум', zh: '增强 放大 增益 声音小 音量增强' },
  'set.normalize': { en: 'normalize normalise loudness night mode compressor quiet loud drc dynamic speech', ru: 'нормализация ночной режим тихо громко компрессор речь перепады громкость', zh: '标准化 夜间 响度 人声 音量忽大忽小 夜间模式' },
  'vset.replaygain': { en: 'replay gain music loudness normalization', ru: 'громкость музыка нормализация теги', zh: '音量 音乐 回放增益' },
  'vset.alang': { en: 'alang dub dubbing original preferred voiceover', ru: 'озвучка дубляж оригинал аудиодорожка перевод русский английский', zh: '配音 原声 音轨 国语 首选 默认音轨' },

  // Subtitles
  'vset.slang': { en: 'subs captions cc slang preferred', ru: 'сабы титры русский русские английский английские перевод', zh: '字幕 中文 英文 首选' },
  'vset.subs_matching': { en: 'subs captions foreign signs native', ru: 'сабы принудительные форсы родной', zh: '字幕 强制 外语' },
  'vset.subs_default': { en: 'subs captions auto enable disable off autoload', ru: 'сабы включать автоматически отключить выключить автозагрузка', zh: '自动 开启 自动加载 禁用 关闭字幕' },
  'vset.sub_scale': { en: 'subs captions bigger scale smaller large', ru: 'сабы крупнее масштаб шрифт увеличить уменьшить', zh: '大小 缩放 字幕字号' },
  'vset.sub_pos': { en: 'subs captions height bottom offset margin', ru: 'сабы высота ниже выше сдвиг отступ', zh: '高度 边距 字幕位置' },
  'vset.sub_border': { en: 'border stroke subs edge', ru: 'сабы контур рамка', zh: '边框 轮廓 勾边 字幕描边' },
  'vset.sub_style': { en: 'shadow subs opaque backdrop', ru: 'сабы тень подложка', zh: '阴影 底色 黑底 字幕背景' },
  'vset.sub_text_opacity': { en: 'transparency alpha subs', ru: 'сабы прозрачность тусклее полупрозрачность', zh: '透明度 半透明 字幕透明' },
  'vset.sub_back_opacity': { en: 'transparency alpha subs backdrop', ru: 'сабы прозрачность подложка полупрозрачность', zh: '透明度 底色 半透明' },
  'set.sub_lift': { en: 'overlap osc subs raise jump', ru: 'сабы перекрывает налезает прыгают', zh: '遮挡 避让 跳动' },
  'vset.sub_font': { en: 'typeface subs captions', ru: 'сабы' },
  'vset.fonts': { en: 'ttf otf typeface install custom load subs', ru: 'установить загрузить свои сабы', zh: '安装 本地 自定义 导入字体' },

  // Torrents
  'catalog.setting': { en: 'tmdb movies shows browse library', ru: 'кино медиатека библиотека', zh: '电影 剧集 电视剧' },
  'catalog.tmdb_label': { en: 'tmdb api mirror', ru: 'метаданные обложки зеркало', zh: '元数据 刮削 接口' },
  'catalog.indexer_label': { en: 'jackett prowlarr torznab jacred indexer torrents tracker', ru: 'индексатор торренты трекер', zh: '索引器 种子 搜片' },
  'torrent.seed': { en: 'seed seeding share ratio p2p', ru: 'сидировать отдача сиды раздача торрент', zh: '做种 上传 分享' },
  'torrent.enc': { en: 'pe mse', ru: 'торрент', zh: '加密 协议加密' },
  'torrent.port': { en: 'upnp nat forwarding firewall mapping', ru: 'порт проброс роутер брандмауэр фаервол', zh: '端口 路由器 端口映射 防火墙' },
  'torrent.route': { en: 'interface adapter bind split direct bypass vpn', ru: 'впн интерфейс адаптер туннель напрямую', zh: '网卡 接口 绕过 分流 直连' },
  'torrent.vpn_ask_setting': { en: 'warning prompt popup dialog', ru: 'впн предупреждение уведомление диалог', zh: '提醒 弹窗 提示' },
  'torrent.proxy': { en: 'proxy socks', ru: 'сокс', zh: '代理 代理服务器' },
  'torrent.dir': { en: 'download downloads directory location path save disk', ru: 'загрузки скачивать путь торрент диск качать', zh: '下载 目录 路径 保存目录 下载路径' },
  'torrent.cache_clear': { en: 'delete disk space free purge temp', ru: 'удалить место на диске кеш освободить почистить', zh: '删除 磁盘 空间 清空 释放 清理缓存' },

  // Casting
  'cast.set_cache': { en: 'chromecast dlna airplay tv delete disk space clean', ru: 'телевизор хромкаст удалить место на диске кеш почистить освободить', zh: '电视 投屏 删除 空间 清理' },
  'cast.set_convert_allowed': { en: 'chromecast dlna airplay tv transcode transcoding encode', ru: 'телевизор хромкаст транскодирование перекодировать', zh: '电视 投屏 转码 自动转换' },
  'sync.relay_label': { en: 'watch party relay sync together friends watchparty', ru: 'синхронизация вместе с друзьями', zh: '一起看 同步 朋友 放映厅 自建' },

  // History
  'set.history': { en: 'recents resume privacy position incognito remember progress private', ru: 'недавние приватность позиция инкогнито запоминать прогресс', zh: '最近 隐私 无痕 播放记录 断点续播 私密' },
  'set.allowed': { en: 'whitelist privacy directory allowlist include', ru: 'белый список приватность', zh: '白名单 隐私' },
  'set.allow_links': { en: 'url urls streams privacy online', ru: 'адреса приватность потоки стримы', zh: '网址 隐私 网络视频 流媒体' },
  'set.excluded': { en: 'blacklist privacy ignore directory blocklist private', ru: 'черный список приватность игнорировать скрыть инкогнито', zh: '黑名单 隐私 忽略 不记录 无痕 屏蔽' },
  'set.link_posters': { en: 'poster thumbnail url cover snapshot', ru: 'постер миниатюра превью обложка скриншот', zh: '海报 缩略图 封面 截图' },
  'set.clear_recent': { en: 'delete remove recents reset', ru: 'удалить недавние сбросить почистить стереть', zh: '删除 最近 重置 清空' },
  'set.clear': { en: 'delete remove erase reset privacy wipe', ru: 'удалить стереть сбросить приватность почистить забыть историю', zh: '删除 重置 隐私 清空历史' },

  // About
  'set.update_check': { en: 'version upgrade latest release', ru: 'версия апдейт обновиться новая релиз', zh: '版本 升级 新版 最新' },
  'set.update_auto': { en: 'version upgrade autoupdate auto-update', ru: 'версия автообновление апдейт скачивать', zh: '版本 升级 自动更新' },
  'set.news': { en: 'announcements notifications beta', ru: 'объявления уведомления анонсы бета', zh: '公告 通知 推送 内测' },
  'set.activity': { en: 'telemetry analytics statistics privacy tracking usage metrics', ru: 'телеметрия аналитика статистика приватность слежка метрика', zh: '遥测 统计 隐私 追踪 上报' },
  'set.crash': { en: 'telemetry sentry errors diagnostics privacy dump', ru: 'телеметрия ошибки вылеты краши диагностика падения дамп', zh: '遥测 错误 诊断 隐私 闪退' },
  'lic.title': { en: 'license licence gpl lgpl open source oss copyright third-party', ru: 'открытый исходный код опенсорс копирайт', zh: '开源 许可证 版权 第三方' },
  'report.verbose': { en: 'logs logging debug trace diagnostics', ru: 'логи лог отладка дебаг диагностика', zh: '调试 诊断 排错' },
  'report.row': { en: 'bug feedback support github discord logs diagnostics', ru: 'баг ошибка поддержка логи багрепорт фидбек проблема дискорд', zh: '反馈 错误 支持 故障 报错' },

  // Plugins
  'set.plugins_install': { en: 'extensions addons add-ons sources', ru: 'расширения дополнения аддоны модули источники', zh: '扩展 附加组件 视频源' },
  'set.plugins_update_check': { en: 'extensions addons version add-ons upgrade', ru: 'расширения версия аддоны дополнения апдейт', zh: '扩展 版本 附加组件 升级' },
  'set.plugins_update_auto': { en: 'extensions addons autoupdate add-ons auto-update', ru: 'расширения автообновление аддоны дополнения апдейт', zh: '扩展 附加组件 升级' },
  'set.plugins_dev_mode': { en: 'dev sdk debug', ru: 'отладка', zh: '调试 热重载' },
  'set.plugins_dev': { en: 'dev sdk directory local unpacked sideload', ru: 'отладка локальный исходники', zh: '目录 调试 本地插件 加载 未打包' },
};
