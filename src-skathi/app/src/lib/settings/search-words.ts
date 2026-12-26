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
  'set.language': { en: 'locale translation russian english chinese', ru: 'перевод локализация русский английский китайский', zh: '翻译 中文 英语 俄语' },
  'ctx.win_remember': { en: 'restore geometry', ru: 'восстанавливать место', zh: '恢复' },
  'ctx.win_fit': { en: 'resize aspect ratio black bars', ru: 'соотношение сторон черные полосы подгонять', zh: '宽高比 黑边' },
  'ctx.win_ontop': { en: 'pin topmost float', ru: 'закрепить поверх остальных', zh: '固定 悬浮' },
  'ctx.win_snap': { en: 'magnet pip picture-in-picture', ru: 'магнит картинка в картинке', zh: '画中画 磁吸' },
  'set.fs_mask': { en: 'full screen flicker', ru: 'полноэкранный мерцание', zh: '闪烁' },
  'set.fs_space': { en: 'full screen desktop mission control', ru: 'полноэкранный рабочий стол', zh: '桌面' },
  'set.new_window': { en: 'multiple instances', ru: 'несколько окон копий', zh: '多开 多窗口' },
  'set.default_app': { en: 'default player file association associations extensions', ru: 'по умолчанию ассоциации расширения', zh: '默认 关联' },
  'set.default_app_audio': { en: 'default player music mp3 flac association', ru: 'по умолчанию музыка ассоциации', zh: '默认 音乐 关联' },
  'set.handler': { en: 'magnet links protocol default', ru: 'магнет ссылки протокол по умолчанию', zh: '磁力 链接 默认' },
  'set.onboarding_again': { en: 'onboarding setup wizard tour tutorial', ru: 'онбординг мастер обучение', zh: '引导 向导 教程' },
  'set.import_v1': { en: 'import migrate transfer', ru: 'импорт перенос миграция', zh: '导入 迁移' },

  // Appearance
  'look.theme': { en: 'skin style design blur transparent', ru: 'скин стиль дизайн оформление прозрачность размытие', zh: '皮肤 外观 透明 模糊' },
  'look.accent': { en: 'color colour highlight purple green pink', ru: 'цвет подсветка зеленый розовый', zh: '颜色 主色' },
  'look.rounding': { en: 'radius', ru: 'радиус закругление', zh: '半径' },
  'look.bar': { en: 'osc toolbar controls blur transparent', ru: 'контролы тулбар прозрачность размытие', zh: '工具栏 透明 模糊' },
  'look.width': { en: 'osc size', ru: 'размер', zh: '大小' },
  'look.compact': { en: 'small osc', ru: 'маленькая', zh: '小' },
  'look.transport': { en: 'play pause position layout', ru: 'пауза воспроизведение расположение', zh: '播放 暂停 位置' },
  'look.title': { en: 'filename name heading', ru: 'имя файла заголовок', zh: '文件名 标题' },
  'look.winbuttons': { en: 'minimize maximize close caption', ru: 'свернуть развернуть закрыть', zh: '最小化 最大化 关闭' },
  'look.preview': { en: 'thumbnail thumbnails storyboard', ru: 'миниатюра эскиз', zh: '缩略图' },
  'set.glass_rim': { en: 'refraction aberration rainbow', ru: 'преломление радуга', zh: '折射 彩虹' },
  'set.autohide': { en: 'autohide osc', ru: 'автоскрытие автоматически', zh: '自动隐藏' },
  'set.hide_delay': { en: 'timeout delay seconds', ru: 'задержка таймаут секунды', zh: '延迟 秒' },
  'set.fade': { en: 'fade transition speed', ru: 'затухание плавность появление скорость', zh: '淡入 淡出 速度' },
  'set.fade_mini': { en: 'fade animation pip', ru: 'анимация затухание', zh: '动画 画中画' },
  'set.cursor_hide': { en: 'mouse pointer', ru: 'мышь указатель', zh: '鼠标 指针' },
  'set.bar_icons': { en: 'glyphs buttons', ru: 'значки кнопки', zh: '按钮' },
  'set.seekbar_thickness': { en: 'timeline progress bar height', ru: 'таймлайн ползунок прогресс высота', zh: '时间轴 高度' },
  'set.time_left': { en: 'remaining duration', ru: 'осталось длительность', zh: '时长' },
  'set.font': { en: 'font', ru: 'гарнитура', zh: '字型' },
  'set.digits': { en: 'numbers font', ru: 'числа', zh: '数字' },
  'set.home_layout': { en: 'start screen', ru: 'стартовый экран', zh: '开始 布局' },
  'set.black_ground': { en: 'oled dark amoled', ru: 'олед темный темная тема', zh: '深色 暗色' },
  'set.seen_limit': { en: 'recents history number', ru: 'недавние история количество', zh: '历史 数量' },
  'set.home_folders': { en: 'directory library filter', ru: 'библиотека каталог фильтр', zh: '目录 媒体库' },
  'covers.setting': { en: 'posters artwork tmdb', ru: 'постеры картинки', zh: '海报' },
  'set.holiday_hat': { en: 'christmas new year santa', ru: 'рождество новый год шапка', zh: '圣诞 新年' },

  // Controls
  'set.preset': { en: 'preset vlc iina potplayer mpc quicktime', ru: 'пресет', zh: '预设' },
  'set.video_click': { en: 'mouse double-click tap', ru: 'мышь щелчок двойное нажатие', zh: '鼠标 双击 单击' },
  'set.pinch': { en: 'gesture touchpad zoom', ru: 'жест тачпад щепотка', zh: '手势 触控板 缩放' },
  'set.wheel': { en: 'scroll', ru: 'скролл прокрутка', zh: '滚动' },
  'set.wheel_step': { en: 'scroll rewind', ru: 'скролл прокрутка', zh: '滚动' },
  'set.speed_wheel': { en: 'scroll playback rate', ru: 'скролл прокрутка ускорение', zh: '滚动 倍速' },
  'set.wheel_sens_y': { en: 'scroll speed', ru: 'скролл прокрутка скорость', zh: '滚动 速度' },
  'set.wheel_sens_x': { en: 'scroll speed swipe', ru: 'скролл прокрутка скорость свайп', zh: '滚动 速度' },
  'set.wheel_reverse_y': { en: 'invert natural scroll scrolling direction', ru: 'скролл прокрутка направление обратный', zh: '反转 自然 滚动 方向' },
  'set.wheel_reverse_x': { en: 'invert natural scroll scrolling direction swipe', ru: 'скролл прокрутка направление обратный свайп', zh: '反转 自然 滚动 方向' },

  // Playback
  'set.seek_short': { en: 'arrows rewind forward skip seconds jump', ru: 'стрелки промотка вперед назад секунды', zh: '方向键 快进 快退 秒' },
  'set.seek_long': { en: 'arrows rewind forward skip seconds jump', ru: 'стрелки промотка вперед назад секунды', zh: '方向键 快进 快退 秒' },
  'set.precise_window': { en: 'fine scrubbing accurate', ru: 'таймлайн медленная', zh: '精细' },
  'set.precise_mini': { en: 'fine scrubbing accurate pip', ru: 'таймлайн медленная', zh: '精细' },
  'vset.fast_backstep': { en: 'previous reverse', ru: 'предыдущий кадр покадрово', zh: '上一帧 逐帧' },
  'look.drag_preview': { en: 'thumbnail thumbnails scrubbing', ru: 'миниатюра эскиз', zh: '缩略图' },
  'set.thumb_exact': { en: 'thumbnail thumbnails keyframe accurate', ru: 'миниатюра эскиз ключевой', zh: '缩略图 关键帧' },
  'set.thumb_wait': { en: 'thumbnail thumbnails timeout delay', ru: 'миниатюра эскиз задержка', zh: '缩略图 延迟' },
  'set.queue': { en: 'playlist directory episodes', ru: 'плейлист серии', zh: '播放列表 剧集' },
  'set.autoadvance': { en: 'autoplay playlist episode continue', ru: 'автовоспроизведение автоплей плейлист серия', zh: '自动播放 连播 下一集' },
  'set.skip_intro': { en: 'skip opening op', ru: 'пропустить опенинг вступление интро', zh: '跳过 片头' },
  'set.keep_first_intro': { en: 'skip opening pilot', ru: 'опенинг вступление интро', zh: '片头' },
  'set.skip_credits': { en: 'skip ending outro ed', ru: 'пропустить эндинг концовка', zh: '跳过 片尾' },
  'set.skip_over_network': { en: 'skip intro internet online', ru: 'опенинг интро интернет', zh: '跳过 在线' },
  'set.skip_databases': { en: 'skip aniskip introdb anime online', ru: 'опенинг интро аниме', zh: '跳过 动漫' },

  // Video
  'vset.hdr': { en: 'hdr10 dolby vision dv hlg high dynamic range', ru: 'долби', zh: '杜比 高动态' },
  'vset.tonemap': { en: 'tonemapping hdr10 dolby vision', ru: 'долби', zh: '杜比' },
  'vset.interp': { en: 'interpolation smooth motion fps judder', ru: 'интерполяция плавность фпс', zh: '插帧 流畅 帧率' },
  'vset.sdr_color': { en: 'colour gamma bt.1886 srgb icc profile washed', ru: 'гамма профиль блеклый', zh: '颜色 伽马' },
  'adj.brightness': { en: 'colour picture dark light', ru: 'светлее темнее', zh: '变暗 变亮' },
  'adj.saturation': { en: 'colour vibrance', ru: 'сочность', zh: '鲜艳' },
  'adj.hue': { en: 'tint colour', ru: 'тон', zh: '色调' },
  'vset.hwdec': { en: 'hwdec hw sw gpu cpu hardware acceleration videotoolbox d3d11va nvdec', ru: 'аппаратное ускорение декодер', zh: '硬件加速 硬解 软解 解码器' },
  'set.gpu': { en: 'gpu video card adapter nvidia geforce amd radeon intel integrated discrete', ru: 'гпу графический процессор ускоритель встроенная дискретная', zh: '图形 独显 核显' },
  'set.play_priority': { en: 'cpu process performance lag stutter', ru: 'процессор процесс производительность тормозит лаги', zh: '进程 性能 卡顿' },
  'vset.quality': { en: 'youtube yt-dlp ytdl resolution stream 1080p 1440p 2160p 4k', ru: 'ютуб разрешение стрим', zh: '分辨率 清晰度 画质' },

  // Audio
  'vset.device': { en: 'speakers headphones sound card bluetooth hdmi', ru: 'колонки динамики наушники звуковая карта', zh: '扬声器 耳机 声卡' },
  'vset.spdif': { en: 'passthrough dolby atmos dts ac3 eac3 truehd avr hdmi surround', ru: 'проброс долби атмос', zh: '直通 源码 杜比 全景声' },
  'set.amplify': { en: 'boost louder amplify gain 200', ru: 'усиление громче тихий звук', zh: '增强 放大' },
  'set.normalize': { en: 'normalize normalise loudness night mode compressor quiet loud', ru: 'нормализация ночной режим тихо громко', zh: '标准化 夜间' },
  'vset.replaygain': { en: 'replay gain music loudness normalization', ru: 'громкость музыка нормализация', zh: '音量 音乐' },
  'vset.alang': { en: 'alang dub dubbing original', ru: 'озвучка дубляж оригинал аудиодорожка', zh: '配音 原声 音轨' },

  // Subtitles
  'vset.slang': { en: 'slang captions cc subs', ru: 'сабы титры', zh: '字幕' },
  'vset.subs_matching': { en: 'captions subs foreign', ru: 'сабы', zh: '字幕' },
  'vset.subs_default': { en: 'captions subs auto enable', ru: 'сабы включать автоматически', zh: '自动 开启' },
  'vset.sub_scale': { en: 'captions subs bigger scale', ru: 'сабы крупнее масштаб шрифт', zh: '大小 缩放' },
  'vset.sub_pos': { en: 'captions subs height bottom', ru: 'сабы высота ниже выше', zh: '高度' },
  'vset.sub_border': { en: 'subs border stroke', ru: 'сабы контур рамка', zh: '边框' },
  'vset.sub_style': { en: 'subs shadow', ru: 'сабы тень', zh: '阴影' },
  'vset.sub_text_opacity': { en: 'subs transparency alpha', ru: 'сабы прозрачность', zh: '透明度' },
  'vset.sub_back_opacity': { en: 'subs transparency alpha', ru: 'сабы прозрачность', zh: '透明度' },
  'set.sub_lift': { en: 'subs overlap osc', ru: 'сабы перекрывает', zh: '遮挡' },
  'vset.sub_font': { en: 'subs typeface', ru: 'сабы', zh: '字型' },
  'vset.fonts': { en: 'ttf otf typeface install', ru: 'установить', zh: '安装' },

  // Torrents
  'catalog.setting': { en: 'tmdb movies shows browse', ru: 'кино', zh: '电影 剧集' },
  'catalog.tmdb_label': { en: 'tmdb', ru: 'метаданные', zh: '元数据' },
  'catalog.indexer_label': { en: 'jackett prowlarr torznab jacred indexer torrents', ru: 'индексатор торренты трекер', zh: '索引器 种子' },
  'torrent.seed': { en: 'seed seeding share ratio', ru: 'сидировать отдача', zh: '做种' },
  'torrent.enc': { en: 'pe mse', ru: 'криптование', zh: '加密' },
  'torrent.port': { en: 'upnp nat forwarding firewall', ru: 'порт проброс роутер', zh: '端口 路由器' },
  'torrent.route': { en: 'interface adapter bind', ru: 'впн интерфейс адаптер', zh: '网卡 接口' },
  'torrent.vpn_ask_setting': { en: 'warning', ru: 'впн предупреждение', zh: '提醒' },
  'torrent.proxy': { en: 'proxy socks', ru: 'сокс', zh: '代理' },
  'torrent.dir': { en: 'download downloads directory location path', ru: 'загрузки скачивать путь', zh: '下载 目录 路径' },
  'torrent.cache_clear': { en: 'delete disk space free', ru: 'удалить место на диске', zh: '删除 磁盘 空间' },

  // Casting
  'cast.set_cache': { en: 'chromecast dlna airplay tv delete disk space', ru: 'телевизор хромкаст удалить место на диске', zh: '电视 投屏 删除 空间' },
  'cast.set_convert_allowed': { en: 'chromecast dlna airplay tv transcode transcoding', ru: 'телевизор хромкаст транскодирование перекодировать', zh: '电视 投屏 转码' },
  'sync.relay_label': { en: 'watch party relay sync together friends', ru: 'синхронизация вместе с друзьями', zh: '一起看 同步 朋友' },

  // History
  'set.history': { en: 'recents resume privacy position incognito', ru: 'недавние приватность позиция инкогнито', zh: '最近 隐私 无痕' },
  'set.allowed': { en: 'whitelist privacy directory', ru: 'белый список приватность', zh: '白名单 隐私' },
  'set.allow_links': { en: 'url urls streams privacy', ru: 'адреса приватность', zh: '网址 隐私' },
  'set.excluded': { en: 'blacklist privacy ignore directory', ru: 'черный список приватность игнорировать', zh: '黑名单 隐私 忽略' },
  'set.link_posters': { en: 'poster thumbnail url', ru: 'постер миниатюра', zh: '海报 缩略图' },
  'set.clear_recent': { en: 'delete remove recents reset', ru: 'удалить недавние сбросить', zh: '删除 最近 重置' },
  'set.clear': { en: 'delete remove erase reset privacy', ru: 'удалить стереть сбросить приватность', zh: '删除 重置 隐私' },

  // About
  'set.update_check': { en: 'version upgrade latest', ru: 'версия апдейт обновиться', zh: '版本 升级' },
  'set.update_auto': { en: 'version upgrade autoupdate', ru: 'версия автообновление', zh: '版本 升级' },
  'set.news': { en: 'announcements notifications telegram', ru: 'объявления уведомления', zh: '公告 通知' },
  'set.activity': { en: 'telemetry analytics statistics privacy tracking', ru: 'телеметрия аналитика статистика приватность', zh: '遥测 统计 隐私' },
  'set.crash': { en: 'telemetry sentry errors diagnostics privacy', ru: 'телеметрия ошибки вылеты краши диагностика', zh: '遥测 错误 诊断 隐私' },
  'lic.title': { en: 'license licence gpl lgpl open source', ru: 'открытый исходный код', zh: '开源 许可证' },
  'report.verbose': { en: 'logs logging debug', ru: 'логи лог отладка', zh: '调试' },
  'report.row': { en: 'bug feedback support github logs', ru: 'баг ошибка поддержка логи', zh: '反馈 错误 支持' },

  // Plugins
  'set.plugins_install': { en: 'extensions addons add-ons', ru: 'расширения дополнения аддоны', zh: '扩展 附加组件' },
  'set.plugins_update_check': { en: 'extensions addons version', ru: 'расширения версия', zh: '扩展 版本' },
  'set.plugins_update_auto': { en: 'extensions addons autoupdate', ru: 'расширения автообновление', zh: '扩展' },
  'set.plugins_dev_mode': { en: 'dev sdk debug', ru: 'отладка', zh: '调试' },
  'set.plugins_dev': { en: 'dev sdk directory', ru: 'каталог отладка', zh: '目录 调试' },
};
