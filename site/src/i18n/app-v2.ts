/*
  The version 2 page's mocks say what version 2 says.

  The same rule as app.ts holds for version 1: a label in a mock of the
  application is the application's label in that language. Version 2's
  dictionaries, src-skathi/app/src/lib/i18n/{en,ru,zh}.ts, are on the `v2`
  branch only, and this page is also built where they are not. So `APP` below is a copy of exactly the strings
  the mocks use, keyed by the application's own key, as they read on that
  branch (2.0.0-beta.94). A label renamed in the application has to be renamed
  here too; a later check can compare this table with those files key by key
  without touching anything else.

  `MOCK` maps a dotted path under `v2.mock` in our dictionaries to the
  application's key; `checkV2MockStrings` holds every one of them to the table
  in every language and stops the build on the first disagreement.
*/
import { LOCALES, type Locale } from './locales.ts'
import { strings } from './index.ts'

type Words = Record<Locale, string>

const APP: Record<string, Words> = {
  'onb.window_title': { en: 'Frame Player 2 Setup', ru: 'Настройка Frame Player 2', zh: 'Frame Player 2 初始设置' },
  'ctx.file': { en: 'File', ru: 'Файл', zh: '文件' },
  'ctx.frame': { en: 'Frame', ru: 'Кадр', zh: '帧' },
  'ctx.playback': { en: 'Playback', ru: 'Воспроизведение', zh: '播放' },
  'ctx.geometry': { en: 'Geometry', ru: 'Геометрия', zh: '尺寸与旋转' },
  'ctx.picture': { en: 'Picture', ru: 'Изображение', zh: '画面' },
  'loop.off': { en: 'Repeat: off', ru: 'Повтор: выключен', zh: '循环：关闭' },
  'ctx.chapter_prev': { en: 'Previous chapter', ru: 'Предыдущая глава', zh: '上一章节' },
  'ctx.chapter_next': { en: 'Next chapter', ru: 'Следующая глава', zh: '下一章节' },
  'set.normalize': { en: 'Volume leveling', ru: 'Выравнивание громкости', zh: '音量均衡' },
  'ctx.speed': { en: 'Speed', ru: 'Скорость', zh: '倍速' },
  'ctx.fullscreen': { en: 'Fullscreen', ru: 'Полноэкранный режим', zh: '全屏' },
  'ctx.mini': { en: 'Mini player', ru: 'Мини-плеер', zh: '迷你播放器' },
  'ctx.window': { en: 'Window', ru: 'Окно', zh: '窗口' },
  'sync.menu': { en: 'Watch together…', ru: 'Смотреть вместе…', zh: '一起看…' },
  'ctx.settings': { en: 'Settings…', ru: 'Параметры…', zh: '设置…' },
  'ctx.about': { en: 'About Frame Player 2', ru: 'О программе', zh: '关于 Frame Player 2' },
  'onb.look_title': { en: 'Appearance', ru: 'Внешний вид', zh: '外观' },
  'look.theme': { en: 'Theme', ru: 'Тема', zh: '主题' },
  'look.style_glass': { en: 'Glass', ru: 'Стекло', zh: '玻璃' },
  'look.style_matte': { en: 'Matte', ru: 'Матовая', zh: '磨砂' },
  'look.style_minimal': { en: 'Minimal', ru: 'Минимальная', zh: '极简' },
  'look.bar': { en: 'Control bar', ru: 'Панель управления', zh: '控制栏' },
  'look.preview': { en: 'Seek preview', ru: 'Превью перемотки', zh: '进度条预览' },
  'set.preview_place_above': { en: 'Above the bar', ru: 'Над панелью', zh: '控制栏上方' },
  'set.preview_place_near': { en: 'By the seekbar', ru: 'У полосы', zh: '紧靠进度条' },
  'look.transport': { en: 'Buttons', ru: 'Кнопки', zh: '按钮' },
  'look.transport_centered': { en: 'Centered', ru: 'По центру', zh: '居中' },
  'look.transport_left': { en: 'Left', ru: 'Слева', zh: '靠左' },
  'look.auto': { en: 'auto', ru: 'авто', zh: '自动' },
  'look.reset': { en: 'Back to auto', ru: 'Вернуть авто', zh: '恢复自动' },
  'accent.system': { en: 'Same as the system', ru: 'Как в системе', zh: '跟随系统' },
  /* The floating bar's labels came to the branch after beta.94, with the bar itself. */
  'look.width': { en: 'Bar width', ru: 'Ширина панели', zh: '控制栏宽度' },
  'look.width_floating': { en: 'Floating', ru: 'Плавающая', zh: '悬浮' },
  'look.size': { en: 'Size', ru: 'Размер', zh: '尺寸' },
  'look.size_regular': { en: 'Regular', ru: 'Обычная', zh: '标准' },
  'look.size_compact': { en: 'Compact', ru: 'Компактная', zh: '紧凑' },
  'ctx.bar_home': { en: 'Put the bar back', ru: 'Вернуть панель на место', zh: '控制栏归位' },
  'look.accent': { en: 'Accent', ru: 'Акцент', zh: '强调色' },
  'accent.violet': { en: 'Violet', ru: 'Фиолетовый', zh: '紫色' },
  'accent.orange': { en: 'Terracotta', ru: 'Терракотовый', zh: '赤陶色' },
  'accent.blue': { en: 'Blue', ru: 'Синий', zh: '蓝色' },
  'accent.cyan': { en: 'Cyan', ru: 'Циан', zh: '青色' },
  'accent.emerald': { en: 'Emerald', ru: 'Изумрудный', zh: '翠绿' },
  'accent.red': { en: 'Red', ru: 'Красный', zh: '红色' },
  'accent.fuchsia': { en: 'Fuchsia', ru: 'Фуксия', zh: '品红' },
  'accent.white': { en: 'White', ru: 'Белый', zh: '白色' },
  'onb.skip': { en: 'Skip', ru: 'Пропустить', zh: '跳过' },
  'onb.next': { en: 'Next', ru: 'Далее', zh: '下一步' },
  'chapter.generic': { en: 'Chapter {n}', ru: 'Глава {n}', zh: '第 {n} 章' },
  'skip.next_episode': { en: 'Next episode', ru: 'Следующая серия', zh: '下一集' },
  'skip.auto_in': { en: '{action} in {seconds} s', ru: '{action} через {seconds} с', zh: '{action}（{seconds} 秒后）' },
  'skip.watch_credits': { en: 'Watch credits', ru: 'Смотреть титры', zh: '观看片尾' },
  'upscale.title': { en: 'Upscaling', ru: 'Повышение чёткости', zh: '超分辨率' },
  'upscale.off': { en: 'Off', ru: 'Выкл.', zh: '关闭' },
  'upscale.video': { en: 'Video', ru: 'Видео', zh: '视频' },
  'upscale.anime': { en: 'Anime', ru: 'Аниме', zh: '动画' },
  'upscale.rtx': { en: 'RTX', ru: 'RTX', zh: 'RTX' },
  'upscale.rtx_on': { en: 'RTX ON', ru: 'RTX ON', zh: 'RTX ON' },
  'upscale.rtx_off': { en: 'RTX OFF', ru: 'RTX OFF', zh: 'RTX OFF' },
  'upscale.rtx_note': { en: 'Done by the NVIDIA driver; its strength is set in the NVIDIA app', ru: 'Выполняет драйвер NVIDIA; сила задаётся в приложении NVIDIA', zh: '由 NVIDIA 驱动完成；强度在 NVIDIA App 中设置' },
  'set.title': { en: 'Settings', ru: 'Параметры', zh: '设置' },
  'set.search': { en: 'Search', ru: 'Найти', zh: '搜索' },
  'set.nav_player': { en: 'Player', ru: 'Плеер', zh: '播放器' },
  'set.nav_media': { en: 'Media', ru: 'Медиа', zh: '媒体' },
  'set.nav_sources': { en: 'Sources', ru: 'Источники', zh: '来源' },
  'set.nav_more': { en: 'More', ru: 'Ещё', zh: '更多' },
  'set.tab_general': { en: 'General', ru: 'Основные', zh: '常规' },
  'set.tab_look': { en: 'Appearance', ru: 'Вид', zh: '外观' },
  'set.tab_playback': { en: 'Playback', ru: 'Проигрывание', zh: '播放' },
  'set.tab_video': { en: 'Video', ru: 'Видео', zh: '视频' },
  'set.tab_audio': { en: 'Audio', ru: 'Аудио', zh: '音频' },
  'set.tab_subs': { en: 'Subtitles', ru: 'Субтитры', zh: '字幕' },
  'set.tab_torrents': { en: 'Torrents', ru: 'Раздачи', zh: '种子' },
  'set.tab_plugins': { en: 'Plugins', ru: 'Плагины', zh: '插件' },
  'set.tab_tv': { en: 'Casting', ru: 'Трансляция', zh: '投屏' },
  'set.tab_keys': { en: 'Controls', ru: 'Управление', zh: '操作' },
  'set.tab_history': { en: 'History', ru: 'История', zh: '历史记录' },
  'set.tab_about': { en: 'About', ru: 'О программе', zh: '关于' },
  'sec.window': { en: 'Window', ru: 'Окно', zh: '窗口' },
  'ctx.win_remember': { en: 'Remember size and position', ru: 'Запоминать размер и положение', zh: '记住大小和位置' },
  'ctx.win_fit': { en: 'Window to video', ru: 'Окно под видео', zh: '窗口适应视频' },
  'ctx.win_fit_free': { en: 'Off', ru: 'Нет', zh: '关闭' },
  'ctx.win_fit_shape': { en: 'Aspect', ru: 'Пропорции', zh: '比例' },
  'ctx.win_fit_size': { en: 'Size', ru: 'Размер', zh: '尺寸' },
  'ctx.win_ontop': { en: 'Always on top', ru: 'Поверх всех окон', zh: '始终置顶' },
  'ctx.win_snap': { en: 'Snap mini player to edges', ru: 'Прилипание мини-плеера', zh: '迷你播放器贴边吸附' },
  'set.new_window': { en: 'Each file in a new window', ru: 'Каждый файл в новом окне', zh: '每个文件在新窗口中打开' },
  'set.new_window_hint': { en: 'A file opened with a double click while a film plays opens in a window of its own, beside it. Settings and history changed in such a window are kept; a window already open takes a changed setting at its next start.', ru: 'Файл, открытый двойным щелчком, пока идёт фильм, откроется в отдельном окне рядом. Настройки и история, изменённые в таком окне, сохраняются; уже открытое окно возьмёт изменённую настройку при следующем запуске.', zh: '播放影片时双击打开的文件会在旁边的独立窗口中打开。在该窗口中更改的设置和历史记录会保留；已打开的窗口在下次启动时才会采用更改后的设置。' },
  'sec.files': { en: 'Files', ru: 'Файлы', zh: '文件' },
  'set.default_app': { en: 'Open videos with Frame Player 2', ru: 'Открывать видео в Frame Player 2', zh: '用 Frame Player 2 打开视频' },
  'set.default_app_is': { en: 'Default', ru: 'По умолчанию', zh: '默认' },
  'set.default_app_audio': { en: 'Also audio', ru: 'И аудио', zh: '同时包括音频' },
  'set.default_app_audio_hint': { en: 'mp3, flac, m4a and other audio files open here too.', ru: 'mp3, flac, m4a и другие аудиофайлы тоже будут открываться здесь.', zh: 'mp3、flac、m4a 等音频文件也用此播放器打开。' },
  'sec.interface': { en: 'Interface', ru: 'Интерфейс', zh: '界面' },
  'set.language': { en: 'Interface language', ru: 'Язык интерфейса', zh: '界面语言' },
  'set.win_fit_hint': { en: '“Aspect” keeps the window’s area and gives it the picture’s shape. “Size” opens the window at the video’s resolution, no larger than the screen, as mpv does. Either way the shape holds while the window is resized.', ru: '«Пропорции» — окно сохраняет свою площадь и принимает форму кадра. «Размер» — окно открывается в разрешении видео, но не больше экрана, как в mpv. В обоих случаях форма держится, когда окно растягивают.', zh: '“比例”会保持窗口面积不变，并让窗口形状与画面一致。“尺寸”会像 mpv 那样按视频分辨率打开窗口，但不超过屏幕大小。无论哪种方式，调整窗口大小时都会保持该形状。' },
  'set.fs_space': { en: 'Fullscreen in a separate Space', ru: 'Полный экран в отдельном пространстве', zh: '在单独的空间中全屏' },
  'set.fs_space_hint': { en: 'The macOS way: the window moves to a Space of its own, and the picture stops for a moment on the way in. When off, the window fills the screen where it is.', ru: 'Как принято в macOS: окно уходит в собственное пространство Spaces, и при входе картинка на мгновение замирает. Если выключить, окно занимает весь экран там, где оно\u00a0есть.', zh: 'macOS 的默认方式：窗口移到自己的空间，进入全屏时画面会停顿一瞬间。关闭后，窗口在当前空间铺满屏幕。' },
  'seek.precise_hint': { en: 'Drag up to seek precisely', ru: 'Тяните вверх для точной перемотки', zh: '向上拖动可精确跳转' },
  /* The plugins' words, from the branch that brings plugins to the beta. */
  'plugin.group_network': { en: 'Network', ru: 'Сеть', zh: '网络' },
  'plugin.group_data': { en: 'Your data', ru: 'Ваши данные', zh: '你的数据' },
  'plugin.group_player': { en: 'The player', ru: 'Плеер', zh: '播放器' },
  'plugin.perm_hosts': { en: 'Connects to servers', ru: 'Подключается к серверам', zh: '连接到服务器' },
  'plugin.perm_hosts_wide': { en: 'Connects to many addresses at once', ru: 'Подключается ко многим адресам сразу', zh: '连接到大量地址' },
  'plugin.perm_user_hosts': { en: 'Connects to an address you give it, your home network included. Each address is asked about separately', ru: 'Подключается к адресу, который вы укажете, в том числе в домашней сети. О каждом адресе спросит отдельно', zh: '连接到你提供的地址，包括本地网络中的地址。每个地址都会单独询问' },
  'plugin.perm_media': { en: 'Plays video and shows pictures from servers. This alone does not let the plugin’s code read anything from them', ru: 'Воспроизводит видео и показывает картинки с серверов. Само по себе это не позволяет коду плагина получать с них данные', zh: '从服务器播放视频并显示图片。仅凭此项，插件自身的代码无法从中读取数据' },
  'plugin.perm_media_wide': { en: 'Plays video and shows pictures from many addresses at once. This alone does not let the plugin’s code read anything from them', ru: 'Воспроизводит видео и показывает картинки со многих адресов сразу. Само по себе это не позволяет коду плагина получать с них данные', zh: '从大量地址播放视频并显示图片。仅凭此项，插件自身的代码无法从中读取数据' },
  'plugin.opt_secrets': { en: 'Keeps a password or a sign-in token', ru: 'Хранит пароль или ключ входа', zh: '保存密码或登录令牌' },
  'plugin.perm_playback': { en: 'Knows which of its own films you watch and how far. Of other films it learns nothing', ru: 'Знает, что из его фильмов вы смотрите и на каком месте остановились. О других фильмах не узнаёт', zh: '知道你观看了它提供的哪些影片以及看到哪里。对其他影片一无所知' },
  'plugin.perm_storage': { en: 'Keeps its own settings on this computer', ru: 'Хранит свои настройки на этом компьютере', zh: '在此电脑上保存自己的设置' },
  'plugin.perm_synced': { en: 'Marks some of its settings as shared between your devices. For now they stay on this computer', ru: 'Помечает часть своих настроек общими для ваших устройств. Сейчас они остаются на этом компьютере', zh: '将部分设置标记为在你的设备间共享。目前它们仍只保存在此电脑上' },
  'plugin.perm_open': { en: 'Starts playback when you press its buttons', ru: 'Запускает воспроизведение, когда вы нажимаете его кнопки', zh: '在你按下它的按钮时开始播放' },
  'plugin.perm_catalog': { en: 'Opens titles in the player’s catalog when you press its buttons', ru: 'Открывает фильмы в каталоге плеера, когда вы нажимаете его кнопки', zh: '在你按下它的按钮时，在播放器的片库中打开影片' },
  'plugin.perm_toast': { en: 'Shows short notices', ru: 'Показывает короткие сообщения', zh: '显示简短提示' },
  'plugin.perm_image': { en: 'Works on pictures it has loaded', ru: 'Обрабатывает картинки, которые загрузил', zh: '处理它已加载的图片' },
  'plugin.perm_browser': { en: 'Opens web pages in your browser when you press its buttons', ru: 'Открывает страницы в браузере, когда вы нажимаете его кнопки', zh: '在你按下它的按钮时，在浏览器中打开网页' },
  'plugin.author': { en: 'By {author}', ru: 'Автор: {author}', zh: '作者：{author}' },
  'plugin.ask_install': { en: 'Install', ru: 'Установить', zh: '安装' },
  'plugin.optional': { en: 'Optional', ru: 'По желанию', zh: '可选' },
}

const MOCK: Record<string, string> = {
  'menu.file': 'ctx.file',
  'menu.frame': 'ctx.frame',
  'menu.playback': 'ctx.playback',
  'menu.geometry': 'ctx.geometry',
  'menu.picture': 'ctx.picture',
  'menu.repeatOff': 'loop.off',
  'menu.prevChapter': 'ctx.chapter_prev',
  'menu.nextChapter': 'ctx.chapter_next',
  'menu.leveling': 'set.normalize',
  'menu.speed': 'ctx.speed',
  'menu.fullscreen': 'ctx.fullscreen',
  'menu.mini': 'ctx.mini',
  'menu.window': 'ctx.window',
  'menu.together': 'sync.menu',
  'menu.settings': 'ctx.settings',
  'menu.about': 'ctx.about',
  'setup.windowTitle': 'onb.window_title',
  'setup.title': 'onb.look_title',
  'setup.theme': 'look.theme',
  'setup.glass': 'look.style_glass',
  'setup.matte': 'look.style_matte',
  'setup.minimal': 'look.style_minimal',
  'setup.bar': 'look.bar',
  'setup.preview': 'look.preview',
  'setup.above': 'set.preview_place_above',
  'setup.near': 'set.preview_place_near',
  'setup.buttons': 'look.transport',
  'setup.centered': 'look.transport_centered',
  'setup.left': 'look.transport_left',
  'setup.auto': 'look.auto',
  'setup.reset': 'look.reset',
  'setup.system': 'accent.system',
  'float.barWidth': 'look.width',
  'float.floating': 'look.width_floating',
  'float.size': 'look.size',
  'float.regular': 'look.size_regular',
  'float.compact': 'look.size_compact',
  'float.putBack': 'ctx.bar_home',
  'setup.accent': 'look.accent',
  'setup.violet': 'accent.violet',
  'setup.orange': 'accent.orange',
  'setup.blue': 'accent.blue',
  'setup.cyan': 'accent.cyan',
  'setup.emerald': 'accent.emerald',
  'setup.red': 'accent.red',
  'setup.fuchsia': 'accent.fuchsia',
  'setup.white': 'accent.white',
  'setup.skip': 'onb.skip',
  'setup.next': 'onb.next',
  'bar.chapter': 'chapter.generic',
  'skip.nextEpisode': 'skip.next_episode',
  'skip.nextIn': 'skip.auto_in',
  'skip.watchCredits': 'skip.watch_credits',
  'upscale.title': 'upscale.title',
  'upscale.off': 'upscale.off',
  'upscale.video': 'upscale.video',
  'upscale.anime': 'upscale.anime',
  'upscale.rtx': 'upscale.rtx',
  'upscale.rtxOn': 'upscale.rtx_on',
  'upscale.rtxOff': 'upscale.rtx_off',
  'upscale.rtxNote': 'upscale.rtx_note',
  'settings.title': 'set.title',
  'settings.search': 'set.search',
  'settings.player': 'set.nav_player',
  'settings.media': 'set.nav_media',
  'settings.sources': 'set.nav_sources',
  'settings.more': 'set.nav_more',
  'settings.general': 'set.tab_general',
  'settings.appearance': 'set.tab_look',
  'settings.playback': 'set.tab_playback',
  'settings.video': 'set.tab_video',
  'settings.audio': 'set.tab_audio',
  'settings.subtitles': 'set.tab_subs',
  'settings.torrents': 'set.tab_torrents',
  'settings.tv': 'set.tab_tv',
  'settings.plugins': 'set.tab_plugins',
  'settings.keys': 'set.tab_keys',
  'settings.history': 'set.tab_history',
  'settings.about': 'set.tab_about',
  'settings.window': 'sec.window',
  'settings.remember': 'ctx.win_remember',
  'settings.fit': 'ctx.win_fit',
  'settings.fitOff': 'ctx.win_fit_free',
  'settings.fitShape': 'ctx.win_fit_shape',
  'settings.fitSize': 'ctx.win_fit_size',
  'settings.onTop': 'ctx.win_ontop',
  'settings.snap': 'ctx.win_snap',
  'settings.newWindow': 'set.new_window',
  'settings.newWindowHint': 'set.new_window_hint',
  'settings.files': 'sec.files',
  'settings.defaultApp': 'set.default_app',
  'settings.defaultAppIs': 'set.default_app_is',
  'settings.alsoAudio': 'set.default_app_audio',
  'settings.alsoAudioHint': 'set.default_app_audio_hint',
  'settings.interface': 'sec.interface',
  'settings.language': 'set.language',
  'settings.fitHint': 'set.win_fit_hint',
  'settings.fsSpace': 'set.fs_space',
  'settings.fsSpaceHint': 'set.fs_space_hint',
  'seek.preciseHint': 'seek.precise_hint',
  'plugin.app.optional': 'plugin.optional',
}

/** The catalog's pages name permissions as the player's consent sheet does: paths under `plugins`. */
const PAGES: Record<string, string> = {
  'group.network': 'plugin.group_network',
  'group.data': 'plugin.group_data',
  'group.player': 'plugin.group_player',
  'perm.hosts': 'plugin.perm_hosts',
  'perm.hostsWide': 'plugin.perm_hosts_wide',
  'perm.userHosts': 'plugin.perm_user_hosts',
  'perm.media': 'plugin.perm_media',
  'perm.mediaWide': 'plugin.perm_media_wide',
  'perm.secrets': 'plugin.opt_secrets',
  'perm.playback': 'plugin.perm_playback',
  'perm.storage': 'plugin.perm_storage',
  'perm.synced': 'plugin.perm_synced',
  'perm.open': 'plugin.perm_open',
  'perm.catalog': 'plugin.perm_catalog',
  'perm.toast': 'plugin.perm_toast',
  'perm.image': 'plugin.perm_image',
  'perm.browser': 'plugin.perm_browser',
  'by': 'plugin.author',
  'one.install': 'plugin.ask_install',
}

const at = (obj: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], obj)

let checked = false

/** Holds every `v2.mock` string, and the catalog's permission words, to version 2's own, in every language; throws on the first build that disagrees. */
export function checkV2MockStrings(): void {
  if (checked) return
  checked = true
  const errors: string[] = []
  for (const lang of LOCALES) {
    const { v2, plugins } = strings(lang)
    for (const [root, held, paths] of [['v2.mock', v2.mock, MOCK], ['plugins', plugins, PAGES]] as const) {
      for (const [path, key] of Object.entries(paths)) {
        const theirs = APP[key]?.[lang]
        if (theirs === undefined) {
          errors.push(`${root}.${path}: no "${key}" in the table`)
          continue
        }
        const ours = at(held, path)
        if (ours !== theirs) errors.push(`${lang} ${root}.${path}: "${String(ours)}" — version 2's ${key} says "${theirs}"`)
      }
    }
  }
  if (errors.length > 0) throw new Error(`Version 2 mock strings differ from the application:\n  ${errors.join('\n  ')}`)
}
