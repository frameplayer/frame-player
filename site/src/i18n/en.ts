/*
  Every word the site's own templates print, in English. This file defines the
  shape: ru.ts and zh.ts are typed against it, so a string added here and not
  there is a type error rather than a gap somebody finds on the live page.

  The guide pages are not here — each is an MDX file of its own — and neither
  are the release notes, which are written once, in English, by the release.

  A string can carry a little markup, rendered by `rich()` in index.ts and
  nothing else, so a translator moves a bold phrase with the words around it:

    **bold**      <b>
    *italic*      <i>
    `mono`        <span class="mono">
    {sep}         the dot between two facts (<span class="sep"></span>)
    {name}        a value the template passes in — keep the braces as they are

  Lists (the checks under a section, the cells of the grid, the questions) are
  matched to their icons and links by position: translate them in place, never
  reorder them.
*/

export const en = {
  meta: {
    title: 'Frame Player — a video player for Windows and macOS',
    description:
      'Free, open-source video player on mpv for Windows and macOS: watch a torrent as it downloads, ' +
      'cast to the TV untouched, resume anything.',
    imageAlt: 'Frame Player: files, links, magnets. One player that gets them right.',
  },

  nav: {
    toTop: 'Frame Player, to the top',
    home: 'Frame Player, home',
    sections: 'Sections',
    open: 'Open anything',
    torrents: 'Torrents',
    tv: 'Television',
    together: 'Together',
    everything: 'Everything else',
    download: 'Download',
  },

  theme: {
    legend: 'Theme',
    systemTitle: 'Match the system',
    system: 'System',
    light: 'Light',
    dark: 'Dark',
  },

  /* The language switch, and the hint that offers this language to a reader
     whose browser asks for it — the hint is written in its own language,
     since it is shown to somebody who reads that one. */
  lang: {
    legend: 'Language',
    hint: 'This page is also in English.',
    open: 'Read in English',
    dismiss: 'Dismiss',
  },

  hero: {
    title: ['Files, links, magnets.', 'One player that gets them right.'],
    lede:
      'Frame Player is a free, open-source video player for Windows and macOS, built on mpv. It ' +
      'streams torrents while they download, casts to Chromecast and DLNA TVs without re-encoding, ' +
      'and lets friends watch together.',
    support: 'Like the player? Support the project',
    shot:
      'Frame Player playing a 4K file from a torrent: a hover preview of a later scene above the ' +
      'seekbar, chapter marks along it, and a skip-intro button over the video.',
  },

  download: {
    windows: 'Download for Windows',
    macos: 'Download for macOS',
    /* The ARM64 installer, beside the buttons: the Windows button switches to
       it by itself only where the browser says what the processor is. */
    windowsArm: 'Windows on ARM',
    version: 'Version {version}',
    platforms: 'Windows 10/11{sep}Apple Silicon',
    license: 'open source, GPL-3.0',
    /* Rounded down to a ten (a hundred past 10 000), so `{n}` always ends in a
       zero — which in Russian always takes the same plural. */
    installs: '{n}+ installs',
  },

  open: {
    h: 'If it points at a video, it opens',
    lede:
      "Files, folders, links, magnets, `.torrent` files and a release's RSS feed all open in one window. Playback is libmpv, so anything mpv plays — MKV, HEVC, AV1, HDR, Dolby Vision — plays here.",
    checks: [
      '**One episode opens the folder** as a queue in natural order: ep2 before ep10.',
      '**Video pages open through yt-dlp**, which the player can install for you when a link first needs it.',
      '**Resume survives a restart**, even for a torrent episode.',
    ],
  },

  torrents: {
    h: 'Watch it while it is still downloading',
    lede:
      'Paste a magnet or open a `.torrent` and Frame Player starts playing while it downloads. Pieces near the playhead come first, and the seekbar shows what has arrived, so you know whether a jump will land.',
    checks: [
      '**Nothing downloads until you open it**, and seeding is off by default.',
      '**Subtitles inside the release attach themselves**, and the next episode is fetched ahead.',
      '**A stall says why:** download rate, peers and how much of the file is on disk.',
    ],
    more: 'How torrent streaming works',
  },

  tv: {
    h: 'Send it to the set, without repacking it first',
    lede:
      'Cast to Chromecast, a DLNA TV or — from a Mac — an AirPlay TV from one button. Each TV in the list says what will happen to *this* file; when the set can play the release as it is — often 4K HEVC HDR with Dolby audio — nothing is re-encoded.',
    checks: [
      '**Otherwise the file is remuxed**, with the video copied rather than re-encoded, so it is ready in seconds.',
      '**A torrent can be cast while it downloads.**',
      '**The window becomes a remote:** keys, chapters and the queue control the TV, and disconnecting resumes on the computer.',
    ],
    more: 'Casting, in detail',
  },

  together: {
    h: 'Two machines, one timeline',
    lede:
      'Share a six-character code and everyone in the room stays on the same position, pauses and episode. Seek on one and the other lands on the same frame, even on a slow connection.',
    checks: [
      '**Drift is corrected by speed, not by seeking** — ten seconds at 103% closes the gap without a jump.',
      '**The room waits for whoever is buffering** and resumes by itself.',
      '**Torrents need no pasting:** everyone joins the same swarm. Only the timeline goes through the relay, never the video.',
    ],
    more: 'How watching together works',
  },

  subs: {
    h: 'Subtitles that are already in sync',
    lede:
      "Frame Player searches OpenSubtitles by the file's hash, which matches your exact release instead of guessing from the title. Title search is the fallback, and the panel says which one you got.",
    checks: [
      '**A frame-rate mismatch is flagged before you download** — a 25 fps subtitle on a 23.976 fps file drifts further out the longer you watch.',
      '**Subtitles move above the controls** while the bar is up, and a delay you set is kept for that file.',
      '**The dub you picked in episode 1 is picked again in episode 2**, matched by language and title, not track number.',
    ],
    more: 'Why subtitles drift out of sync',
  },

  catalog: {
    h: 'Find something to watch without leaving the player',
    lede:
      'Browse posters, seasons and localized titles, then pick a release from your own Torznab indexer, such as Jackett or Prowlarr — the player ships with none. It opens as a torrent, with resume and the queue.',
    checks: [
      '**Releases are sorted by quality**, then dynamic range, then seeders.',
      "**The player carries no API key**: metadata goes through the project's own proxy.",
      '**It is the one feature that sends what you search for**, so it has an off switch, and everything else works without it.',
    ],
  },

  resume: {
    h: 'Pick up where you left off, in anything',
    lede:
      'Files, links and torrent episodes all resume where you stopped. The start screen lists what is unfinished, each with a poster frame taken from the video itself.',
    checks: [
      '**A finished video leaves the list by itself**, and a torrent remembers which episodes you watched.',
      '**A season is one row, not nine cards**, and clicking it continues the episode you were on.',
    ],
  },

  picture: {
    h: 'The picture, cropped and tuned by eye',
    lede:
      "Auto crop removes black bars baked into the video by measuring frames across the whole file, and the window takes the picture's shape. Brightness, contrast, saturation and gamma adjust live, with the menu out of the way.",
    checks: [
      "**One choice covers the season**: each episode is measured on its own, so a wider finale is not cut to the pilot's bars.",
      '**It works on a torrent still downloading.**',
      '**Set a correction for one file, its playlist or everything**; when two disagree, the player asks which to keep.',
    ],
    more: ['How auto crop finds the bars', 'Why the same video looks darker in mpv than in QuickTime'],
  },

  everything: {
    h: 'The parts you only notice when they are missing',
    lede: 'Small things other players get almost right.',
    cells: [
      { h: 'On screen in half a second', p: '**0.56 s** from click to a usable window on an Apple Silicon Mac: nothing loads before you need it.' },
      { h: 'Live media info', p: 'Codec, resolution, audio layout and the real bitrate, refreshed every second while the panel is open.' },
      { h: 'The window remembers where it was', p: 'Size and position come back at launch, or the window fits the video without leaving the screen.' },
      { h: 'The preview is the frame you land on', p: 'Seekbar thumbnails sharpen to the exact frame once the cursor stops, not the keyframe before it.' },
      { h: 'Skip intro that knows what an intro is', p: 'Chapters match by their whole title, so "Ending the war for good" is never taken for the credits.' },
      { h: 'A mini player that stays put', p: 'Small, always on top and snapped to a corner. On macOS it floats over other apps in fullscreen.' },
      { h: '47 actions, all rebindable', p: 'Hotkeys follow physical keys, so they work in any keyboard layout. J, K and L do what you expect.' },
      { h: 'HDR, Dolby Vision, anything', p: 'Decoded by libmpv, as in mpv and IINA: full format coverage, hardware decoding and HDR tone mapping.' },
      { h: 'A–B loops and frame steps', p: 'Loop the stretch between two marks, and step one frame forward or back.' },
      { h: 'Zoom and pan without a jump', p: 'Zoom and position change in the same frame, so the picture never jumps between two redraws.' },
      { h: 'Export the frame you are on', p: 'Save or copy the exact decoded frame, HDR tone mapping included.' },
      { h: 'Audio that behaves', p: 'Pick the output device, level a film that whispers then shouts, and keep an audio delay per file.' },
      { h: 'The folder is the queue', p: 'The next episode starts after a countdown you can cancel. Repeat one file, the queue, or nothing.' },
      { h: 'Folders that leave no trace', p: 'Mark a folder private and nothing about it is recorded or sent anywhere. There is no account, and the player reports one thing, once: that it was installed.' },
      { h: 'Your own mpv.conf still wins', p: 'Settings change only their own lines in mpv.conf, so options you wrote by hand survive.' },
    ],
    spare:
      'Oops — this square needed covering. Fifteen does not divide by two, so at this width the grid comes up one short. Widen the window and the corner goes away.',
  },

  faq: {
    h: 'Questions',
    /* Each answer stands on its own and names the player, because an answer
       engine quotes one answer, not the page around it. `more` is a page that
       says more, shown after the answer and left out of the structured data. */
    items: [
      {
        q: 'What is Frame Player?',
        a: 'Frame Player is a free, open-source video player for Windows 10, Windows 11 and Apple Silicon Macs, built on libmpv. It plays local files, links and torrents, streams a torrent while it downloads, casts to Chromecast and DLNA TVs, and lets several people watch on one timeline.',
      },
      {
        q: 'Is Frame Player free?',
        a: 'Yes. Frame Player is free and open source under the GPL-3.0, with no account, no subscription and no ads.',
      },
      {
        q: 'Can Frame Player play a torrent before it finishes downloading?',
        a: 'Yes. Paste a magnet link or open a .torrent file and playback starts while it downloads; the pieces near the playhead are fetched first. Seeding is off by default.',
        more: { href: '/torrent-streaming', label: 'How torrent streaming works' },
      },
      {
        q: 'Can Frame Player cast to a TV?',
        a: 'Yes, to Chromecast and other Google Cast devices and to DLNA TVs, and from a Mac to an Apple TV or a TV with AirPlay. When the TV can play the file as it is, Frame Player sends it without re-encoding; otherwise it remuxes the file and copies the video stream.',
        more: { href: '/cast-to-tv', label: 'Casting to a TV' },
      },
      {
        q: 'How is Frame Player different from VLC or IINA?',
        a: 'Frame Player decodes with libmpv, the engine behind mpv and IINA, and runs on both Windows and macOS, while IINA is macOS only. It has torrent streaming and watching together built in, which neither VLC nor IINA has, and casts to Chromecast and DLNA TVs without re-encoding; VLC casts only to Chromecast, converting the video on the fly, and IINA does not cast.',
        more: { href: '/compare/vlc', label: 'Frame Player compared with VLC' },
      },
      {
        q: 'Does Frame Player collect data?',
        a: 'No tracking and no account. Besides the update check and the services you use yourself, such as subtitle search, Frame Player sends one anonymous report on its first launch that names only the platform. Frame Player 2 instead reports at most once on a day you use it: its version, the system and roughly how long ago it was installed, with no identifier and nothing about what you watch. If something in it breaks, it reports where in its code, with no names of your files. Both can be turned off in Settings → About, which also shows the last daily report.',
      },
      {
        q: 'Does Frame Player run on Linux or Intel Macs?',
        a: 'Not yet. Frame Player is built for Windows 10 and 11, on x64 and on ARM, and for Macs with Apple Silicon.',
      },
      {
        q: 'Is Frame Player the same app as FramePlayerX?',
        a: 'No. FramePlayerX is a separate video player for the Steam Frame headset, and only the names are alike. Frame Player is a desktop player for Windows and macOS, and its only site is frameplayer.app.',
      },
    ] as { q: string; a: string; more?: { href: string; label: string } }[],
  },

  recent: {
    h: 'Recently changed',
    lede: 'Releases come often and install themselves. This is what the last few brought.',
    andMore: 'and {n} more',
    all: 'Every release',
  },

  /* The GitHub stars: the count's label for a screen reader, the button, and the one request after a download. */
  stars: {
    label: 'GitHub stars:',
    give: 'Star on GitHub',
    started: 'Download started',
    ask: 'If you like the player, give it a star on GitHub.',
  },

  final: {
    title: ['Open something.', 'It will remember where you stopped.'],
    copy: 'Copy',
    copied: 'Copied',
    copyWhat: 'the install command',
    notarized: 'macOS builds are notarized',
    unsigned: 'Windows builds are unsigned and stop once at SmartScreen',
    star: 'Like Frame Player? GitHub stars help others find it.',
  },

  /* The way to the version 2 beta (components/Beta.astro); its name and headline are `v2`'s own. */
  beta: {
    text: 'Rebuilt without the browser engine inside. The beta installs beside version 1 and leaves it as it is.',
    open: 'See version 2',
  },

  footer: {
    elsewhere: 'Elsewhere',
    source: 'Source',
    updates: 'Updates',
    plugins: 'Plugins',
    pluginDocs: 'Plugin docs',
    support: 'Support',
    docs: 'Documentation',
    license: 'License',
    guides: 'Guides',
    allGuides: 'All guides',
    built: 'built on libmpv, FFmpeg and librqbit',
    /* `{heart}` is the drawn heart, `{author}` the link to its author. */
    made: 'Made with {heart} by {author}',
    love: 'love',
  },

  article: {
    breadcrumb: 'Breadcrumb',
    updated: 'Updated {date}',
    questions: 'Questions',
    readNext: 'Read next',
    kind: { feature: 'Feature', guide: 'Guide', comparison: 'Comparison' },
  },

  /* `/guides`: every guide, comparison and feature page, by topic (views/Guides.astro). */
  guides: {
    title: 'Guides — video formats, picture, subtitles, casting',
    description:
      'Guides for Frame Player on Windows and Mac: files that will not open, HDR and upscaling, subtitles, casting to a TV, torrents, and how it compares with other players.',
    h: 'Guides',
    lede: 'What the player does and how to fix what goes wrong with a film. Every page carries the day it was last checked.',
    /* The mark on a guide about version 2. */
    v2: 'Version 2',
    topics: {
      features: 'Features',
      files: 'Formats and codecs',
      picture: 'Picture',
      subtitles: 'Subtitles and TV',
      compare: 'Comparisons',
    },
  },

  updates: {
    title: 'Updates — every Frame Player release',
    description:
      'What each version of Frame Player changed, newest first: new features, improvements and fixes for Windows and macOS.',
    feedTitle: 'Frame Player updates',
    h: 'Updates',
    lede: 'What every version changed, newest first. The player installs updates by itself, so this is mostly a record of what arrived.',
    latest: 'Latest: {version}, {date}',
    feed: 'Atom feed',
    /* Shown above the list on a page in any language but English: the notes
       themselves are written once, in English. */
    english: 'The release notes are written in English.',
  },

  support: {
    title: 'Support Frame Player — donate from any country',
    description:
      'Frame Player is free and open source. Support it through GitHub Sponsors, Patreon, a Russian bank card or crypto.',
    h: 'Support Frame Player',
    lede: 'The player is free, open source and has no ads. Support pays for what keeps it that way.',
    whyH: 'Where it goes',
    /* Read in this order, next to the choice of how to pay. */
    why: [
      { t: 'Signed builds', d: 'The Apple developer account that keeps the macOS build notarized, and signing for the Windows one.' },
      { t: 'Servers', d: 'The relay for watching together and the service behind the catalog.' },
      { t: 'Time', d: 'New versions, fixes, and an answer to every issue.' },
    ],
    /* `{github}` is a link to the repository, its text the word "GitHub". */
    free: 'Can’t donate? A star on {github} and telling a friend help too.',
    /* `{links}` is the author's accounts: X, and Threads as well on the Russian page. */
    news: 'The author writes about the player on {links}.',
    ask: 'How would you like to pay?',
    tabs: { card: 'Card from any country', ru: 'Russian bank card', crypto: 'Crypto' },
    rec: 'Recommended',
    /* `{name}` is the service: "Go to Patreon". */
    open: 'Go to {name}',
    inTelegram: 'Open in Telegram instead',
    crypto: 'Crypto',
    hints: {
      github: 'No fee is taken. One-time or monthly, and your name goes in the README.',
      patreon: 'A monthly membership with news from the author. The fee is higher than GitHub’s.',
      tribute: 'Through Telegram, with a Russian bank card.',
      cloudtips: 'By card or SBP, with no sign-up.',
      crypto: 'Works from any country, through NOWPayments.',
    },
  },

  notFound: {
    title: 'Not found — Frame Player',
    description: 'There is nothing at this address. Head back to the start, or download Frame Player.',
    h: 'Seeked past the end.',
    lede:
      'There is no frame at this address. The link may be old, mistyped, or pointing at something that has since moved.',
    back: 'Back to the start',
    download: 'Download Frame Player',
    osd: 'Nothing to play',
    osdSub: '404 — failed to open this address',
    /* What the window says once the page knows the address it was asked for. */
    osdPath: '404 — failed to open /{path}',
    subline: '— Are you sure this is the right address?',
    skip: 'Skip to the start',
  },

  /*
    `/llms.txt` — the site in one file for something that reads rather than
    renders. Plain Markdown, not the markup of `rich()`; `{placeholders}` are
    addresses and versions. The summary is three lines of a quote, and stays
    three lines.
  */
  llms: {
    summary: [
      'A free, open-source video player for Windows and macOS, built on libmpv. It plays local files,',
      'links and magnet torrents, streams a torrent while it downloads, sends a file to a Chromecast or',
      'a DLNA television without re-encoding it, and keeps several people on one timeline in a room.',
      'It steps forward and backward one frame at a time and saves or copies the current frame.',
    ],
    version: 'Version {version}{released}. License: GPL-3.0-or-later.',
    released: ', released {date}',
    platforms: 'Windows 10 and 11 (x64 and ARM64), macOS on Apple Silicon. No account, no tracking; one anonymous report of the first launch, and in Frame Player 2 an anonymous daily one that can be turned off.',
    start: 'Start here',
    home: '[Home]({url}): what the player is, with every feature in short.',
    v2: '[Frame Player 2 beta]({url}): the next version, a native app that installs beside version 1. The download links below are version 1.',
    updates: '[Updates]({url}): what every release changed, newest first.',
    guidesPage: '[Guides]({url}): every guide, comparison and feature page, by topic.',
    plugins: '[Plugins]({url}): reviewed plugins for Frame Player 2, and how to make and list one.',
    pluginDocs: 'Writing a plugin',
    pluginDocsAll: '[The whole plugin documentation in one file]({url})',
    downloads: '[Download for Windows]({windows}) · [Windows on ARM]({windowsArm}) · [Download for macOS]({macos}): always the current release.',
    features: 'Features',
    comparisons: 'Comparisons',
    guides: 'Guides',
    project: 'Project',
    source: '[Source code]({url}): Rust, Svelte and Go, GPL-3.0-or-later.',
    docs: '[Documentation]({url}): how the player works inside, and why.',
    releases: '[Releases]({url}): installers for every version, with the same notes as /updates.',
    notes: 'Notes',
    markdown: 'Every page here is also served as Markdown: add `.md` to its address, or ask for `text/markdown`.',
    dated: 'Pages carry the date they were last checked against the player; quote that date with the page.',
    languages: 'Other languages',
    language: '[{name}]({url})',
  },

  /* A guide as Markdown (`<page>.md`): the words around the page's own text. */
  markdown: {
    figure: 'Figure: {caption}',
    diagram: 'Diagram: {caption}',
    note: 'Note.',
    source: 'Source: {url}',
    updated: 'Updated: {date}',
    questions: 'Questions',
  },

  pieceMap: {
    label:
      'A row of 48 pieces. Everything before the playhead and a little after it is on disk; the next pieces are being fetched first, the ones after them are queued, a short run further on is on disk from an earlier jump, and the rest has not been asked for.',
    playhead: 'playhead',
    have: 'on disk',
    next: 'fetched first',
    soon: 'queued behind them',
    jump: 'on disk from an earlier jump',
    none: 'not asked for',
  },

  /*
    The application's own interface, as the mocks draw it. Where the player
    has a string of its own (src/lib/i18n/), the mock says what the
    player says in that language — a mock is a picture of the program, not of
    a translation of it. Titles of files stay as they are in every language.
  */
  mock: {
    common: {
      thisFile: 'This file',
      playlist: 'Playlist',
      addFile: 'Add file…',
      left: '{t} left',
      peers: '{n} peers',
      download: 'Download',
      withKey: '{label} ({key})',
    },
    opener: {
      title: 'Open a link',
      prompt: 'Paste a link, a magnet or a feed',
      go: 'Open',
    },
    torrent: {
      show: 'Orbital Night',
      season: 'season 2',
      watched: 'watched',
      seedingOff: 'seeding off',
    },
    cast: {
      title: 'Playing on TV',
      rooms: ['Living room', 'Kitchen', 'Bedroom'],
      asIs: 'Plays as it is',
      prepared: 'Prepared before it starts',
      checking: 'Checking how this device can be reached…',
    },
    room: {
      code: 'Code',
      seek: 'seek',
      sameFrame: 'both on the same frame',
      inSync: 'in sync',
      you: 'You',
      youInitial: 'Y',
      friend: 'Anna',
      friendInitials: 'AN',
      host: 'host',
      joined: 'joined',
      laptop: 'laptop',
      desktop: 'desktop',
    },
    subs: {
      line: '— Everything you can see out there is older than the ground you stand on.',
      title: 'Subtitles',
      off: 'Off',
      find: 'Find subtitles…',
      dialog: 'Find subtitles',
      search: 'Search',
      exactHint: 'Matched by the file itself — same release, the timing fits as is.',
      downloads: '{n} downloads',
      exact: 'exact match',
    },
    player: {
      skipIntro: 'Skip intro',
      audioTrack: 'Audio track',
      tracks: ['English', 'English (5.1)', 'Russian (dub)'],
      delay: 'Delay',
      reset: 'Reset',
      chapter: 'Chapter 2',
      chapterName: 'The Terminator Line',
      chapterCamp: 'Camp at the Shore',
    },
    picture: {
      looking: 'Looking for black bars…',
      crop: 'Crop',
      auto: 'Auto',
      none: 'None',
      color: 'Brightness and color',
      brightness: 'Brightness',
      contrast: 'Contrast',
      saturation: 'Saturation',
      gamma: 'Gamma',
      applyTo: 'Apply to',
      allFiles: 'All files',
    },
    upscale: {
      title: 'Upscaling',
      off: 'Off',
      video: 'Video',
      anime: 'Anime',
      strong: 'Strong',
      active: 'Active: the picture is 2.2× its own size',
    },
    catalog: {
      title: 'Catalog',
      posters: ['Dust Lines', 'Wet Season', 'Night Shift', 'The Crossing'],
      /* The title bar's film and its year. */
      year: '{title} ({year})',
      dubs: '2 dubs',
    },
    start: {
      hint: 'Drop a video file here, or open one with the button',
      openFile: 'Open file',
      openLink: 'Open a link',
      catalog: 'Catalog',
      continue: 'Continue watching',
      torrents: 'Torrents',
      link: 'link',
      longNight: 'The Long Night',
      highway: 'Night Highway (2023)',
      totality: 'Totality, start to finish',
      videos: '9 videos',
      onDisk: '7.4 GB on disk',
      continueAt: 'continue: S02E03 — 23:14 left',
    },
  },

  /* What each picture shows, for a reader who cannot see it. Keyed by the
     picture's name in assets/img; one picture can be described twice when two
     places show different things in it. */
  alt: {
    orionMoon: 'A spacecraft in sunlight with the Moon beyond it',
    highwayTrails: 'Star trails over a desert highway',
    highwayRoad: 'Star trails over a desert road at night',
    lakeGalaxy: 'The Milky Way reflected in a mountain lake',
    lakeTrails: 'Star trails turning above a mountain lake',
    lakeTent: 'A lit tent on the shore of a mountain lake',
    earthAurora: 'Earth at night under the aurora, seen from orbit',
    cometSea: 'A comet low over a calm sea at night',
    ridgeHiker: 'A hiker under the Milky Way on a dark ridge',
    surfGlow: 'Bioluminescent surf on a beach at night',
    moonEclipse: 'A deep red eclipsed moon over a dark ridge',
  },

  /* The plugin catalog at /plugins. `group`, `perm` and the words taken from the consent
     sheet are the player's own (app-v2.ts holds them to it). */
  plugins: {
    title: 'Plugins for Frame Player 2',
    description: 'Reviewed plugins for Frame Player 2: media servers, online services, free films and film lists.',
    h: 'Plugins',
    lede: 'Film sources and lists for Frame\u00a0Player\u00a02. Every plugin in the catalog is reviewed by hand.',
    empty: {
      title: 'The first plugins are coming soon',
      text: 'We review every plugin before it appears here.',
    },
    list: {
      title: 'In the catalog',
      all: 'All',
      filter: 'Category',
    },
    yours: {
      title: 'Your plugin',
      text: 'Build it with the Toolkit and add it to the catalog.',
    },
    can: {
      title: 'What plugins can do',
      items: [
        {
          title: 'Connect a media server',
          text: 'Browse and play your home library right in the player.',
        },
        {
          title: 'Open online services',
          text: 'Sections and playback through a service’s official API.',
        },
        {
          title: 'Play free films',
          text: 'Archives of films that anyone is allowed to watch.',
        },
        {
          title: 'Add tools',
          text: 'Your own subtitles and chapters for any film you open.',
        },
      ],
      /* Said of the last item: a plugin has no way yet to a film it did not open itself. */
      soon: 'Coming soon',
      not: 'We do not list plugins that give access to content without the rights to it, or that bypass payment, sign-in or regional limits.',
    },
    make: {
      title: 'Build your own plugin',
      text: 'A plugin is a few Svelte components. You describe what to show, and the player draws the interface. No styles to write.',
      kit: 'Open the Toolkit',
      code: 'An example plugin: fifteen lines that load a list of films and show them as posters',
      result: 'The result in the player',
    },
    get: {
      title: 'Add your plugin to the catalog',
      steps: [
        {
          title: 'Send a request',
          text: 'Tell us where the code is, what the plugin connects to and why its users may watch that content.',
        },
        {
          title: 'Publish a release',
          text: 'Once the request is approved, make a release in your repository and attach the package.',
        },
        {
          title: 'Open a pull request',
          text: 'Add one file to the catalog. We rebuild the package from source and review the code.',
        },
      ],
      form: 'Send a request',
      rules: 'Catalog rules',
      fine: 'The form and the rules are on GitHub, in English.',
    },
    /* /plugins/install#<owner>/<repository>: a plugin outside the catalog. */
    from: {
      title: 'A plugin from GitHub',
      warn: 'It is not in the Frame Player catalog, and we have not checked it. Install only what you trust.',
      text: 'The player takes the plugin from this repository’s latest release that has one. It first shows what the plugin may do, and installs it only when you agree.',
      old: 'Nothing happens? These links need Frame Player 2 beta 108 or later.',
      report: 'Something wrong with this plugin? Write to {mail}.',
      blocked: 'This page no longer installs plugins from this repository.',
      none: 'An install link ends with a repository on GitHub: {example}',
      docs: 'How to make such a link',
      noRelease: 'This repository has no release with the plugin yet, so there is nothing to install. Look again once its author has published one.',
      releases: 'Its releases on GitHub',
      several: 'The release of this repository the player would take has more than one plugin file, and the player takes only one. Its author has to fix the release.',
      unusable: 'The plugin file in the release the player would take is one it cannot install: larger than 16 MB, or with a checksum it does not read. Its author has to fix the release.',
      missing: 'There is no such repository on GitHub, or it is private.',
    },
    wild: {
      title: 'Unofficial plugins',
      button: 'See unofficial plugins',
      warn: 'Nobody has checked them. Install only what you trust.',
    },
    complaint: {
      title: 'Report a plugin',
      text: 'Write to {mail}: which plugin, and what the problem is. If it breaks the rules, we will remove it from the catalog.',
    },
    one: {
      back: 'All plugins',
      needs: 'Needs Frame Player 2.',
      needsLink: 'Download',
      note: 'The player first shows what the plugin may do, and installs it only when you agree.',
      /* /plugins/<id>/install: the page that opens the player by itself. */
      go: {
        title: 'Install {name}',
        text: 'Your browser asks whether to open Frame Player 2. The player then shows what the plugin may do, and installs it only when you agree.',
        open: 'Open Frame Player 2',
        none: 'Do not have Frame Player 2 yet?',
        page: 'More about the plugin',
      },
      stuck: {
        title: 'Nothing opened?',
        text: 'This button opens Frame Player 2. If it is not on this computer yet, download it and press the button again.',
        link: 'Download Frame Player 2',
      },
      shots: { title: 'Screenshots', close: 'Close', previous: 'Previous screenshot', next: 'Next screenshot', count: '({n} of {all})' },
      plays: 'What it plays',
      may: 'What it may do',
      mayNothing: 'It asks for nothing.',
      about: 'Details',
      author: 'Author',
      version: 'Version',
      license: 'License',
      code: 'Source code',
      reviewed: 'Reviewed code',
      package: 'Package',
      size: '{kb} KB',
      hash: 'Checksum',
      install: 'Install',
      off: 'You can switch it on as you install it, or later in the list of plugins.',
    },
    category: {
      'own-server': 'Media server',
      'official-api': 'Online service',
      'public-domain': 'Public domain',
      'open-licence': 'Open license',
      tool: 'Tool',
    },
    group: {
      network: 'Network',
      data: 'Your data',
      player: 'The player',
    },
    perm: {
      hosts: 'Connects to servers',
      hostsWide: 'Connects to many addresses at once',
      userHosts: 'Connects to an address you give it, your home network included. Each address is asked about separately',
      media: 'Plays video and shows pictures from servers. This alone does not let the plugin’s code read anything from them',
      mediaWide: 'Plays video and shows pictures from many addresses at once. This alone does not let the plugin’s code read anything from them',
      secrets: 'Keeps a password or a sign-in token',
      playback: 'Knows which of its own films you watch and how far. Of other films it learns nothing',
      storage: 'Keeps its own settings on this computer',
      synced: 'Marks some of its settings as shared between your devices. For now they stay on this computer',
      open: 'Starts playback when you press its buttons',
      catalog: 'Opens titles in the player’s catalog when you press its buttons',
      toast: 'Shows short notices',
      image: 'Works on pictures it has loaded',
      browser: 'Opens web pages in your browser when you press its buttons',
    },
    by: 'By {author}',
  },

  /*
    The version 2 beta's page (/v2, views/V2.astro and components/v2/). Its
    own branch: the page has its own sections, its own mocks and its own
    application to quote.

    The headline is animated a word at a time: `|` ends its first line, a
    plain space separates two of its words, and a non-breaking space keeps two
    together (a preposition with its noun), since a word is the unit that
    comes out of the dark and never breaks. `headlineGap` is what stands
    between two words when the line is read aloud — nothing in Chinese.

    `mock` is version 2's own interface: every string there is the
    application's (origin/v2, src-skathi/app/src/lib/i18n/), held to it by
    i18n/app-v2.ts. Titles of files stay as they are in every language, as on
    the home page's mocks.
  */
  v2: {
    meta: {
      title: 'Frame Player 2 beta',
      /* The page's own title in a search result; `title` is its short name, on the home page too. */
      searchTitle: 'Frame Player 2 beta — a native video player for Windows and Mac',
      description:
        'Frame Player 2 is a free, open-source video player for Windows and macOS, now native: no browser engine ' +
        'inside. Glass that sees the film, menus that leave the window, intro skipping without chapters. The beta ' +
        'installs beside version 1.',
      imageAlt:
        'Frame Player 2 beta: the same player, every pixel new. Native now, with no browser engine inside.',
    },

    nav: {
      chip: 'beta',
      sections: 'Sections',
      native: 'Native',
      look: 'Look',
      glass: 'Glass',
      window: 'Window',
      plugins: 'Plugins',
      beside: 'Beside version 1',
      cta: 'Get the beta',
      download: 'Download',
    },

    collab: 'Frame Player, built with Skathi',

    hero: {
      headline: 'The same player,|every pixel new.',
      headlineGap: ' ',
      lede:
        'Frame Player 2 plays files, links and torrents on Windows and macOS. It is native now, with no browser ' +
        'engine inside: its glass sees the film behind it, its menus open past the window’s edge, and paused on ' +
        'Windows it uses under a tenth of the processor time it used to.',
      imac:
        'An iMac in a dark room. Frame Player 2 is playing a close-up of the sun, and the screen\'s light falls on ' +
        'the wall and the stand below it.',
      under: 'The same mpv, the same settings and history.',
    },

    /* The buttons and the line under them, drawn under the headline and again
       at the end. `get` is the line a phone shows in place of the buttons. */
    download: {
      windows: 'Beta for Windows',
      macos: 'Beta for macOS',
      windowsShort: 'Windows',
      macosShort: 'macOS',
      get: 'Frame Player runs on Windows and macOS. Or download it here: {links}.',
      listSep: ', ',
      send: 'Send the link to my computer',
      copied: 'Link copied',
      /* The one line under the buttons: the portable build, which no button
         offers, and what the player costs. */
      portable: 'Portable .zip for Windows',
      facts: ['Free and open source'],
    },

    bench: {
      title: 'Native now. No\u00a0browser inside.',
      lede:
        'Version 1 kept a browser engine running beside the player, with its helper processes. Version 2 is one ' +
        'process that draws the film and the interface together. That makes it lighter, and it makes possible ' +
        'what comes next on this page.',
      measuredOn: 'Measured on',
      windows: 'Windows',
      macos: 'macOS',
      /* The headline figure of each system: `n` large, `unit` small after it. */
      bigWindows: { n: '10', unit: '×', text: 'less processor time when nothing is playing' },
      bigMacos: { n: '27', unit: '%', text: 'less processor time for a 4K film in fullscreen' },
      cpuIdle: 'Processor, start screen',
      cpuPlay: 'Processor, playing',
      memIdle: 'Memory, start screen',
      memPlay: 'Memory, playing',
      noFile: 'no file',
      fullscreen4k: '4K, fullscreen',
      v1: 'Version 1',
      v2: 'Version 2',
      vsTitle: 'Next to the players you already have',
      vsText:
        'Processor time while a 4K film plays in fullscreen, with what the system spends drawing the window. ' +
        'Lower is lighter.',
      mpvHardware: 'mpv, hardware decoding',
      mpvInstalled: 'mpv, as installed',
      software: 'software decoding',
      noteWindows:
        'Windows 11, a Ryzen 7 9800X3D with an RTX 5080 and a 4K screen at 240 Hz. Frame Player 2 beta 94 against ' +
        '1.52.0, the mean of two runs on 12 December 2026.',
      noteMacos:
        'macOS 26, a MacBook Pro with an M3 Max. Frame Player 2 beta 94 against 1.53.1, the mean of two runs on ' +
        '12 December 2026. In a small window the two versions use about the same processor time, and version 2 a ' +
        'little more memory: 1,090 MB against 936 MB on the same film.',
      /* The footnote under both systems: `{system}` is that system's own sentence above. */
      note:
        '{system} Processor time includes what the system spends drawing the window, and “playing” is a 4K HEVC film in ' +
        'fullscreen. The other players run as installed, on the same machine and film, and one mpv row has hardware ' +
        'decoding turned on. The first time a file opens, both versions of Frame Player spend a minute or two ' +
        'building the seek previews; the numbers here are after that.',
    },

    skip: {
      title: 'Skip intros and credits, even without chapters.',
      lede:
        'The player compares an episode’s sound with its neighbor’s: the stretches that repeat are the intro and ' +
        'the credits. The file needs no chapters. Skip away: life is short.',
      /* The roles in the closing credits the window rolls. */
      roles: ['Written by', 'Directed by', 'Director of photography', 'Music by', 'Edited by', 'Production design', 'Sound'],
      /* Invented people, one per role above: Lorem Ipsum and trade jokes. */
      names: ['Lorem Ipsumson', 'Dolor Sitamet', 'Otto Focus', 'Al Legro', 'Jump Cutler', 'Ply Woodson', 'Mike Check'],
      /* The series' own title card at the start of an episode. */
      episode: 'Episode {n}',
      how: 'Same sound in both episodes',
      howLabel:
        'The sound of two episodes as two rows of bars. Near the start and near the end of both, a stretch ' +
        'of sound has exactly the same shape: the player marks them as the intro and the credits, at different times ' +
        'in each episode.',
      intro: 'Intro',
      credits: 'Credits',
      points: [
        '**Hands off.** With auto-play on, "Next episode" counts down five seconds and plays on.',
        '**Intros too.** Turn on "Skip intros automatically" under Playback.',
        '**Done means done.** An episode left in its credits counts as watched.',
      ],
      cap:
        'Works on episodes that are fully on your computer, and nothing about them is sent anywhere.\nChapters that ' +
        'mark the intro and credits are used as they are.',
    },

    escape: {
      title: 'The menus have finally escaped.',
      lede:
        'A menu is a window of its own now. It opens past the player’s edges, however small the player is, as in any ' +
        'other native app, and the settings have room too. Some of you asked for this in capitals.',
    },

    mini: {
      title: 'A mini player with a big personality.',
      lede:
        'It floats over your work. A pinch resizes it, a pull upwards seeks to the second, and its settings open ' +
        'in a window beside it.',
      half: 'Half the screen',
      steps: [
        { where: 'Mac', title: 'Pinch it bigger', text: 'Two fingers grow it up to half the screen, and it keeps its corner.' },
        { where: 'Mac and Windows', title: 'Seek to the second', text: 'Hold the timeline and pull up: the higher the pointer, the finer the seek.' },
        { where: 'Mac and Windows', title: 'Settings beside it', text: 'They open full size in a window of their own.' },
      ],
    },

    /* The floating control bar. The settings' names are the app's (`v2.mock.float`,
       `v2.mock.settings`), filled in where the braces are. */
    float: {
      title: 'Drop the bar anywhere.',
      lede:
        'Besides the bar across the window, version 2 has a floating one: a small panel in the middle of the ' +
        'window that you can drag anywhere over the picture, as in IINA or Infuse.',
      bar: 'Control bar. Drag it, or move it with the arrow keys; Home puts it back.',
      try: 'Try it: drag the bar by its background. A double click puts it back.',
      points: [
        '**It stays where you put it.** The place is kept across launches, in a window and in fullscreen alike. ' +
          'Put against an edge, the bar keeps to it in a window of any size.',
        '**It snaps to the middle.** Near the middle line and its home at the bottom it takes hold, with a tick on a ' +
          'haptic trackpad.',
        '**Back in one move.** Double-click its background, or choose {putBack} in the right-click menu.',
        '**Subtitles step aside.** While the bar stands low in the window, subtitles are lifted over it.',
      ],
      cap:
        'Turn it on in {settings} → {appearance} → {barWidth} → {floating}, or with {floating} under ' +
        '{barWidth} in the first-launch setup.',
    },

    upscale: {
      title: 'Upscaling: 480p with self-respect.',
      lede:
        'Low-resolution video gets sharper on a big screen. The player can use the upscalers of NVIDIA, Intel and ' +
        'Apple or its own neural networks, and lists only what your computer has.',
      points: [
        '**RTX, Intel, Apple.** NVIDIA and Intel cards on Windows. On a Mac, Apple silicon with macOS 26, for ' +
          'standard-definition video.',
        '**Video.** A neural network that cleans and sharpens films and series.',
        '**Anime.** Keeps drawn lines crisp.',
      ],
    },

    look: {
      title: 'Pick a look. Then change your mind.',
      lede: 'On first launch a short setup opens right over the player, so you see every choice as you make it. Try it below.',
      sheet: 'Appearance of the player around this panel',
      cap: 'All of it can be changed later in Settings, under Appearance.',
      points: [
        '**Tune it over your film.** “{live}” in the settings opens a panel over whatever is playing, and every change ' +
          'shows at once. Don’t like it? Put it back as it was.',
        '**Corners that agree.** The islands at the top and the control bar are rounded around one point, and on a Mac ' +
          'the window with them. One slider moves them all, or set each on its own.',
        '**The title where you want it.** At the top, in the control bar or in both places.',
      ],
    },

    glass: {
      title: 'Glass that knows what’s behind it.',
      lede:
        'The film and the interface are drawn together, so the control bar and the title are real frosted glass: ' +
        'they blur the very frame behind them, and change as the picture does.',
      points: [
        '**No shade across the top.** The title and the player’s name stand on small islands of glass, and the picture ' +
          'between them stays as bright as it was shot.',
        '**Only the picture.** The black bars of a wide film never smear into the glass.',
        '**White stays white.** Subtitles under the bar keep their color.',
        '**Buttons stay readable.** A bright spot behind an icon is dimmed just enough.',
      ],
    },

    hdr: {
      title: 'The film is blinding. The controls don’t blink.',
      lede:
        'An HDR film can be brighter than the interface over it. Version 2 gives the bar a denser shade and brighter ' +
        'text, so it stays easy to read.',
      old: 'An ordinary bar',
      new: 'Frame Player 2’s bar',
    },

    motion: {
      title: 'A window that keeps up with your hands.',
      lede:
        'Resize it or go fullscreen: the window, the picture and the controls move as one, and the film keeps ' +
        'playing.',
      cards: [
        { where: 'Mac and Windows', title: 'Fullscreen in one smooth motion', text: 'No black flash, no frozen picture.' },
        { where: 'Mac', title: 'Resize while it plays', text: 'Drag an edge and the picture keeps playing at the new size, without a stutter.' },
        {
          where: 'Mac and Windows',
          title: 'The window takes the picture’s shape',
          text: 'Choose 4:3 or 2.35:1 and the window reshapes with it, and holds that shape while you drag.',
        },
      ],
    },

    plugins: {
      title: 'Your sources. Right in the player.',
      lede: 'Connect your media library or an outside source. A plugin adds a section to the player that looks and works as if it were built in.',
      source: {
        title: 'Your own source',
        text: 'For example, a Jellyfin server at home. Sign in once, and all your films are in the player.',
      },
      lists: {
        title: 'Lists and ratings',
        text: 'Picks and scores from your favorite site.',
      },
      ask: {
        title: 'You decide what to allow',
        text: 'A plugin cannot read your files or your watch history.',
      },
      kit: {
        title: 'A Toolkit for people and AI agents',
        text: 'Everything you need to make your own plugin.',
        items: [
          {
            title: 'Instructions for agents',
            text: 'Share the link, and your agent can start',
          },
          {
            title: 'Reference',
            text: 'Every interface element and the API',
          },
          {
            title: 'Ready examples',
            text: 'A media server and a film catalog',
          },
          {
            title: 'Check and build',
            text: 'The commands are included',
          },
        ],
        open: 'Open the Toolkit',
      },
      catalog: {
        title: 'Plugin catalog',
        text: 'Every plugin is reviewed by hand.',
        open: 'Open the catalog',
      },
      credit: 'Jellyfin logo:',
    },

    /* The grid's cells, in the order of their icons. */
    grid: {
      title: 'New window. New bugs, too.',
      lede: 'You can report the bugs right from the player, with one button. Here is the rest: what else is new, and what never left.',
      cells: [
        { title: 'Everything version 1 does', text: 'Torrents, RSS, the catalog, casting, watching together, subtitle search and web links.' },
        { title: 'A TV that cannot play the file', text: 'The player converts the video for it while you watch.' },
        { title: 'Nothing lands on the bar', text: 'Buttons, menus, messages and subtitles never cover the control bar.' },
        { title: 'Seek previews from the start', text: 'On by default. HDR films are previewed in HDR, and links get previews too.' },
        { title: 'Quiet when nothing plays', text: 'The video engine and the torrent client run only while needed. Your battery notices.' },
        { title: 'Updates on their own', text: 'Downloaded in the background, installed when you quit.' },
        { title: 'Report a problem from the player', text: 'One button, no GitHub account. Personal details are removed first.' },
        { title: 'Your history comes along', text: 'The beta brings over your history, settings, hotkeys and subtitle fonts from version 1.' },
      ],
      /* The joke cell: `said` is what a screen reader says for the shouted heading. */
      blazing: {
        title: 'bLaZiNg FaSt',
        said: 'Blazing fast',
        text: 'Powered by Skathi, a native UI framework made by furries. We measured: the tails add zero milliseconds to frame time.',
      },
    },

    beside: {
      title: 'Try the new one. Keep the old one.',
      lede:
        'Frame Player 2 is a separate app with its own settings and history. Version 1 stays exactly as it is, for ' +
        'as long as you want it.',
      checks: [
        'Importing only copies: nothing of version 1 is changed or removed',
        'Downloaded torrents stay in version 1 for now',
        'Your files keep opening in version 1 until you choose otherwise',
        'To go back, quit version 2. To remove it, delete it like any app',
      ],
    },

    sky: {
      title: 'Light one more star',
      lede: 'Every spark here is a star the project has on GitHub. They help new people find Frame Player.',
    },
    final: {
      title: 'Get the beta. It doesn’t bite.',
    },

    footer: {
      about: 'A free, open-source video player for Windows and macOS. Version 2 is in beta.',
      beta: 'Beta',
      v1: 'Version 1',
      home: 'Home',
      updates: 'Updates',
      project: 'Project',
      source: 'Source code',
      report: 'Report a problem',
      discord: 'Discord community',
      free: 'Free and open source',
      builtOn: 'Built on mpv and Skathi',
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

    /* Numbers with their units, as each language writes them. The digits come
       from Intl in the page's language (`n`); the time left is the app's own
       form, which has no words in it. */
    fmt: {
      percent: '{n} %',
      megabytes: '{n} MB',
      left: '−{t}',
    },

    mock: {
      menu: {
        file: 'File',
        frame: 'Frame',
        playback: 'Playback',
        geometry: 'Geometry',
        picture: 'Picture',
        repeatOff: 'Repeat: off',
        prevChapter: 'Previous chapter',
        nextChapter: 'Next chapter',
        leveling: 'Volume leveling',
        speed: 'Speed',
        fullscreen: 'Fullscreen',
        mini: 'Mini player',
        window: 'Window',
        together: 'Watch together…',
        settings: 'Settings…',
        about: 'About Frame Player 2',
      },
      setup: {
        windowTitle: 'Frame Player 2 Setup',
        title: 'Appearance',
        theme: 'Theme',
        glass: 'Glass',
        matte: 'Matte',
        minimal: 'Minimal',
        auto: 'auto',
        reset: 'Back to auto',
        system: 'Same as the system',
        accent: 'Accent',
        violet: 'Violet',
        orange: 'Terracotta',
        blue: 'Blue',
        cyan: 'Cyan',
        emerald: 'Emerald',
        red: 'Red',
        fuchsia: 'Fuchsia',
        white: 'White',
        skip: 'Skip',
        next: 'Next',
      },
      bar: {
        chapter: 'Chapter {n}',
      },
      /* The floating bar's settings and its menu item, as the app names them. */
      float: {
        barWidth: 'Bar width',
        floating: 'Floating',
        full: 'Full width',
        compact: 'Compact bar',
        compactOn: 'On',
        compactOff: 'Off',
        putBack: 'Put the bar back',
      },
      skip: {
        nextEpisode: 'Next episode',
        nextIn: '{action} in {seconds} s',
        watchCredits: 'Watch credits',
      },
      upscale: {
        title: 'Upscaling',
        off: 'Off',
        video: 'Video',
        anime: 'Anime',
        rtx: 'RTX',
        rtxOn: 'RTX ON',
        rtxOff: 'RTX OFF',
        rtxNote: 'Done by the NVIDIA driver; its strength is set in the NVIDIA app',
        apple: 'Apple',
        appleNote: 'Done by macOS (VideoToolbox)',
      },
      settings: {
        title: 'Settings',
        search: 'Search',
        player: 'Player',
        media: 'Media',
        sources: 'Sources',
        more: 'More',
        general: 'General',
        appearance: 'Appearance',
        live: 'Adjust over the video',
        playback: 'Playback',
        video: 'Video',
        audio: 'Audio',
        subtitles: 'Subtitles',
        torrents: 'Torrents',
        tv: 'Casting',
        plugins: 'Plugins',
        keys: 'Controls',
        history: 'History',
        about: 'About',
        window: 'Window',
        remember: 'Remember size and position',
        fit: 'Window to video',
        fitOff: 'Off',
        fitShape: 'Aspect',
        fitSize: 'Size',
        onTop: 'Always on top',
        snap: 'Snap mini player to edges',
        newWindow: 'Each file in a new window',
        newWindowHint: 'A file opened with a double click while a film plays opens in a window of its own, beside it. Settings and history changed in such a window are kept; a window already open takes a changed setting at its next start.',
        files: 'Files',
        defaultApp: 'Open videos with Frame Player 2',
        defaultAppIs: 'Default',
        alsoAudio: 'Also audio',
        alsoAudioHint: 'mp3, flac, m4a and other audio files open here too.',
        interface: 'Interface',
        language: 'Interface language',
        fitHint: '“Aspect” keeps the window’s area and gives it the picture’s shape. “Size” opens the window at the video’s resolution, no larger than the screen, as mpv does. Either way the shape holds while the window is resized.',
        fsSpace: 'Fullscreen in a separate Space',
        fsSpaceHint: 'The macOS way: the window moves to a Space of its own, and the picture stops for a moment on the way in. When off, the window fills the screen where it is.',
      },
      seek: {
        preciseHint: 'Drag up to seek precisely',
      },
      /* An invented plugin: its name, its author and its reasons are the plugin's words; `app` is the player's. */
      plugin: {
        connect: 'Connect to the server',
        address: 'Server address',
        user: 'Name',
        guest: 'Guest',
        password: 'Password',
        signIn: 'Sign in',
        resume: 'Continue watching',
        films: 'Films',
        ranked: [
          {
            title: 'The Crossing',
            about: '2025, drama',
            score: '8.9',
          },
          {
            title: 'Comet over the Sea',
            about: '2025, sci-fi',
            score: '8.6',
          },
          {
            title: 'Night Shift',
            about: '2024, thriller',
            score: '8.1',
          },
          {
            title: 'Aurora',
            about: '2025, documentary',
            score: '7.4',
          },
        ],
        started: [
          'Last Light',
          'Far Signal',
          'The Long Ridge',
        ],
        app: {
          optional: 'Optional',
        },
      },
    },
  },
}

export type Strings = typeof en
