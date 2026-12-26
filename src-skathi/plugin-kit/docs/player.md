# What the player does with it

What a plugin can count on, and what it is held to. Every limit here is the player's, not a convention.

- **The network.** `fetch` reaches the manifest's `hosts` and the addresses the viewer allowed (`requestOrigin`, with
  `"userHosts": true`), redirects included. A host of `mediaHosts` is the player's to load films, subtitles and
  pictures from, and `fetch` is refused there ([`hosts` and `mediaHosts`](manifest.md#hosts-and-mediahosts)). A plugin
  that may reach nothing has no `fetch` at all: look at `app.origins` before you call a server of the viewer's, they
  can take the address back in the settings.
- **A server at home** is reached by its digits (`http://192.168.1.20:8420`) or by a name this computer finds. When
  the viewer allows a name, they see the addresses of their network it leads to, and of that network it may lead to those
  alone: if it leads to another one later, its requests fail (the log says so) until `requestOrigin` is called again from a press and the
  viewer agrees to the new address. A name only the home network answers for (`.local`, `.lan`, a bare `nas`) is looked
  up only after a press, and `requestOrigin` throws when it is not found or leads to no address of this network: ask for
  the address in digits then.
- **`requestOrigin` starts the plugin again** when the viewer agrees, and never answers in the old one. Keep what you were
  about to do in `storage` before you ask, and do it in `start()` when `app.granted` is the address: a sign-in form that
  waits for the call to answer waits forever.
- **A certificate of the viewer's own server.** An `https` server they allowed whose certificate the system does not trust
  (one they made themselves) fails as any refused connection; the player asks the viewer at their next press in the plugin
  whether to accept that certificate. When they do, the plugin starts again and the server is held to that certificate
  alone, its films and pictures too; a different one is asked about again. A server named in `hosts` or `mediaHosts` is always held to
  the system's trust.
- **A page in the browser** (`app.openExternal`, permission `browser`): a sign-in, a code to enter on a site. `https`,
  or `http` at an address the viewer allowed the plugin (`app.origins`): the page of their own server. In answer to
  the viewer's press, at most 3 a minute; the player says which server it opened.
- **Every answer is read or let go of**: `await answer.body?.cancel()` when its status was enough. The ones left unread are
  kept and count against the plugin's memory.
- **Pictures** are fetched by the player, from the same addresses and from `mediaHosts`, with the cookies of the
  plugin's own `fetch` and with no header of yours: a key goes into the query or a cookie. PNG, JPEG, GIF, WebP, AVIF;
  no SVG; up to 8 MiB, 8192 px a side and 33 megapixels.
- **A film** plays from an address the plugin may reach or from a host of `mediaHosts`, and so does everything its
  playlist names and every redirect on the way; one to any other server is refused. `headers` go with each request, so
  **every server the film is loaded from reads them**: the playlist's, the segments', the one a redirect leads to. Put
  there only what is for all of them, and never the key of your service's API: ask the API for an address with a
  short-lived token in it instead. A cookie goes to the servers it was set for. One set by a host without a `Domain`,
  whose name a host of `mediaHosts` is under (`example.com` and `cdn.example.com`), does not go with a film at all:
  the film's reader on macOS would give it to both. Put a server whose films need such a cookie in `hosts`, or use an
  address with a token. When the player itself reads a film (`prepare` below), it keeps `Authorization` and `Cookie`
  from a host that is in `mediaHosts` alone and is not the film's own; nothing holds back any other header, nor any at
  all while the film plays. A value cannot end in a backslash, nor hold a control character. `subtitles` (files your
  server keeps beside it), `chapters` (for a stream without its own) and `skip` (the opening and the credits) feed the
  player's subtitle menu, chapter list and Skip button. `ids` says which title it is in the public catalogs
  (MyAnimeList, AniList or AniDB for anime, IMDb for the rest; TMDB's alone finds only anime), with its episode: the Skip button then offers
  the opening and the credits other viewers marked, found in databases on the viewer's computer. `episodes` (or `previous` and `next`) is the season around it,
  by keys: the player's queue, Next and Previous and the next episode at the end come from it, and each is asked of
  `open` just before it plays, so a plugin that gives a season answers `open` for every key in it. Name the whole of it, up
  to 5000 episodes: the viewer finds any of them in the queue. A player from before long seasons takes 300, and the
  kit gives it the part around the film by itself. While one episode
  plays, `open` is also asked for the next with `prepare: true`: nothing plays, the player reads a few minutes of its
  start and end to find its opening and credits (the viewer can switch that off; never on a metered connection). Give
  `skip` and nothing of your films is read. What to give for a series, and why: [below](#a-plugin-with-series). A film from a server with an accepted certificate gets no cookie marked
  `Secure`: send a key in `headers` or the address.
- **What the player plays as it is** (`player.capabilities()`, with `player.open`): video and audio codecs, containers,
  segmented streams, HDR kinds, subtitle formats and the largest picture, by FFmpeg's names, so that a media server
  can send the file itself rather than a transcode. It is the same on every machine (what the player's decoders take,
  never the computer's graphics or screen), and it is asked without a press.
- **A code to type elsewhere** (`<fp-code>`): a sign-in or pairing code, shown large with the player's own Copy button.
  The player copies it when the viewer presses that button; a plugin never reaches the clipboard itself.
- **A link or a key to copy** (`<fp-copy>`): up to 8192 characters in a box like a field's, with the same button.
- **A rating on a card** goes in one place: `corner` over the picture, where it is compared across a grid or a list.
  `marks` then carry what the corner and the tick do not say (a genre, "new", the quality), and a film seen to the end
  is `watched`, not a mark as well:

  ```svelte
  <fp-card title={film.title} image={film.poster} corner={film.rating.toFixed(1)} cornertone={film.rating >= 7 ? 'ok' : 'normal'}
    marks={[{ text: film.genre, tone: 'muted' }]} watched={film.seen} />
  ```
- **A card's own menu** (`menu`, `onmenu`): what else can be done with a film besides opening it (open it on your
  service's site, add it to a list), as rows of the player's own menu. The card gets a “…” button, which opens it, as do
  a right click on the card, a Control-click on a Mac, and the menu key or Shift+F10 while the card has the keyboard.
  Escape closes it, and so does a change of the film or of its items under it. Up to 8 items,
  `{ id, label, icon, glyph }`, the drawing optional; `onmenu` is given the `id` of the one chosen. A choice is the
  viewer's press, so `app.openExternal` (permission `browser`) and `player.open` may answer it:

  ```svelte
  <fp-card title={film.title} image={film.poster}
    menu={[{ id: 'site', label: t('open_on_site'), icon: 'external' }]}
    onmenu={({ id }) => id === 'site' && app.openExternal(`https://example.org/film/${film.id}`)} />
  ```

  Without `onmenu`, or on a `disabled` card, there is no button and no menu. A player from before this opens none:
  keep what the menu offers on the film's page as well.
- **A title's page** (`<fp-detail>`) says the same of its film: a rating among the `facts` as a mark, `progress` or `watched`
  on the poster, and what belongs to the title itself (watched, a favorite, a list) as `actions` at the end of its line.
  Emoji are drawn in one color, so name an `icon` or give a `glyph`, which may have colors of its own (below):

  ```svelte
  <fp-detail title={film.title} image={film.poster} progress={film.progress} watched={film.seen}
    facts={['1963', { text: '7.7', icon: 'star', label: t('rating') }, { text: '95%', tone: 'ok' }]}
    actions={[{ id: 'favorite', icon: 'heart', label: t('favorite'), on: film.liked, busy: saving }]}
    onaction={({ id }) => mark(id)} />
  ```
- **A drawing in color**, such as the mark of a rating service, is a `glyph` of filled shapes: path data in a 24 by 24 box
  and a color each, the first at the back, up to 16 of them. A shape without a `fill` takes the color of the text. It
  works wherever a `glyph` does: a mark, a fact, a button, an action. An SVG file is not taken as it is: bring its paths to the
  24 by 24 box (36 by 24 for a mark with `wide: true`) and copy their `d` and `fill`, each color as `#rrggbb` (`red` and `#f00` are not taken). Put a `d` on one line, with
  spaces for its tabs and line breaks. Gradients, outlines and the even-odd rule are not drawn.

  ```ts
  const ripe = [
    { d: 'M4 14.2a8 7 0 1 0 16 0a8 7 0 1 0-16 0z', fill: '#e8472b' },
    { d: 'M12 2.5l2.6 4.4 4.4 1.2-7 2-7-2 4.4-1.2z', fill: '#1f9d45' },
  ];
  const facts = [{ text: '95%', glyph: ripe, icon: 'star' as const, label: 'Critics' }];
  ```

  A player that knows no shapes draws the `icon` beside them. Without one, a mark keeps its text there, a button of an icon
  alone is empty and an action is left out. Simplify a detailed logo: an old player is sent no list of marks, facts or
  actions that is over 32768 characters with its drawings.
- **What the plugin hears of it** (`playback`): `started`, `progress`, `paused`, `resumed`, `track` when the viewer
  picks one, `ended` when it played to its end, and `stopped` once for every opening, after `ended` too. `failed` when the
  stream did not begin within 30 seconds. An answer is waited for as any call; `stopped` for 1.5 seconds when the player
  is quitting, and a late one does not count against the plugin.
- **Which opening an event is of** is its `session`, the number `player.open` answered with. One key may be opened
  twice in a moment (a second press, another quality): the first then ends with a `stopped` of its own session while the
  second begins. A later opening has a higher number until the player is closed. Events may come before the answer of
  `player.open` does, so keep what you know by `session`, not by key, and fill in the rest when the answer comes:

  ```ts
  const sessions = new Map<number, { key: string; position: number }>();
  // in `playback`: the events carry the key, so nothing has to be known before them
  playback({ session, key, type, position }) {
    if (type === 'stopped') sessions.delete(session);
    else sessions.set(session, { key, position });
  }
  // where you open it
  const { session } = await player.open(film);
  ```
- **Another stream of the same film.** A service that keeps each translation as a stream of its own lists them in
  `variants` and says in `variant` which one this is; the player's audio menu offers them over the stream's own tracks,
  and calls `open` with `variant` when the viewer chooses. With `player.replace(session, film)` the plugin puts a stream
  in the place of its own one that plays, when an address expired or its server stopped answering: after a press, or
  once by itself after `failed`. Either way it is one film that goes on:
  - the stream that plays goes on until the new one is ready, and stays if there is none;
  - the place, the pause, the speed, the queue and the viewer's tracks are kept; `startAt`, `resume` and `episodes` of
    the new film are not read;
  - a new stream that does not open gives way to the one before it, once, and the viewer is told;
  - the events are of two sessions: the old one ends with `stopped` and `replacedBy`, the new one begins with
    `started` and `replaces`. Nothing is `ended`. A tracker that marks a film as put away on `stopped` passes one with
    `replacedBy` by;
  - only the newest counts: a late answer after another choice, Next or another film plays nothing;
  - it is not offered while casting to a television or watching together.

  ```ts
  open: async ({ key, variant }) => {
    const item = await api.item(key);
    const voice = variant ?? item.voices[0].id;
    return {
      key, title: item.title, url: await api.stream(key, voice), variant: voice,
      variants: item.voices.map((v) => ({ id: v.id, label: v.name, lang: v.lang })),
    };
  },
  ```
- **Subtitles that are streams of their own.** `Film.subtitles` is for files that fit the stream that plays. Subtitles
  made for another release, or drawn into the picture of another stream, are variants with `kind: 'subtitle'`: the
  subtitle menu lists them over the tracks of the stream, and choosing one goes as for any variant.

  ```ts
  variants: [
    { id: 'dub', label: 'Studio dub', lang: 'en' },
    { id: 'raw', label: 'No subtitles', kind: 'subtitle', off: true },
    { id: 'tv', label: 'TV release, in the picture', lang: 'en', kind: 'subtitle' },
    { id: 'disc', label: 'Disc release, Japanese sound', lang: 'en', kind: 'subtitle' },
  ],
  variant: 'raw',
  ```

  - **Say what else changes in the `label`.** Another stream may have another sound or only the original one; the player
    keeps the viewer's audio language where the new stream has it, and neither asks nor warns.
  - **A subtitle variant stands for one track of its stream**: the one the film returned for it names in `subtitle`, or
    the first. That track is not listed a second time, and choosing the variant turns it on, over the subtitles the viewer
    had before. Its other tracks are listed under it. Name it every time: opened again from the history, a film that
    names none goes by what the viewer last chose in the player, an earlier Off among it.
  - **For subtitles in the picture say `subtitle: false`** in the film returned. A stream with no subtitle track and no
    `subtitles` is taken for one by itself; one that has tracks as well is not.
  - **Off** turns the track off. Mark the stream with a clean picture `off: true`, and Off switches to it from subtitles
    in the picture; one of `kind: 'subtitle'` is then the menu's Off and has no row of its own. The mark may stand on a
    variant of the audio menu instead. Without one, Off leaves subtitles in the picture where they are.
    `playback` hears a `track` with `place: null` first, and then `open` is asked for that variant.
  - **`variant` is still one id**, of the stream that plays, whichever menu lists it, and not always the entry ticked: with
    another track of that stream on, or none, the subtitle menu ticks that track, or Off. While a subtitle variant plays, the
    audio menu ticks no variant but the stream's own track, and the other way round. A service with a stream for every
    pair of dub and subtitles gives each menu the streams that make sense beside the one that plays.
  - The subtitle keys go through the tracks of the stream that plays and load no other; the on/off key does what Off does.

  A player before `2.0.0-beta.126` lists every variant in the audio menu, so a label has to make sense there too. To leave
  them out for it:

  ```ts
  const beta = Number(/^2\.0\.0-beta\.(\d+)$/.exec(app.version)?.[1] ?? Infinity);
  const listed = beta >= 126 ? variants : variants.filter((v) => v.kind !== 'subtitle');
  ```
- **Watching together.** A room is told nothing of your film until its viewer agrees to it, once for the plugin; then it
  sees the title, the length and the plugin's name, and never the address. Set `shareable: true` on a film whose `key` and
  `source` mean the same for every viewer and hold nothing private (a server's address, a token and an account's number
  are private): the others are then offered to open it with their own copy of the plugin, through their own account.
  Their `open` is asked with `room: true`: that key came from somebody else, so check it as any input, and answer with a
  film that is `shareable` as well, or with a refusal. A `source` that stands for one viewer's server must be named the
  same for everybody who has it, or the others' plugins will not know it.
- **The address of a film is never kept.** The history has `key` and `source`; when the viewer chooses the film there, `open`
  is called and the film it *returns* is played. It may return nothing, and the player says the film could not be opened.
- **Say why it cannot be played.** `open` may return a refusal instead of a film: `{ refused: 'sign-in' }`, `no-access`,
  `no-variant`, `unavailable` or `network`. The player says it in the viewer's language, with the plugin's name, and
  with `action` gives one button: `'settings'` (your settings), `'retry'` (the same request again) or
  `{ section: 'home', route: 'sign-in' }`, which opens that section with `route` in its props. It is asked for by the
  viewer, so nothing of yours is shown, and nothing else is opened in its place: the next episode does not play because
  this one was refused, and a film whose other variant was refused plays on. With `prepare: true` it is not shown at all.

  ```ts
  open: async ({ key }) => {
    const answer = await api.stream(key);
    if (answer.status === 401) return { refused: 'sign-in', action: { section: 'home', route: 'sign-in' } };
    if (!answer.ok) return { refused: 'network', action: 'retry' };
    return { key, title: answer.title, url: answer.url };
  },
  ```
- **An optional permission starts off**: the viewer may switch it on as they install or update the plugin (a switch on
  its line of the sheet) or later in the settings, and take it back at any time. Until they allow it, a call of `storage`,
  `secrets`, `toast`, `player` or `catalog` is a rejected promise and everything else of the plugin works: catch it. Without
  `net` there is no `fetch`. `image` cannot be optional: without it `skathi:image` is not there to import.
- **What is allowed now** (`app.allowed('playback')`): whether the plugin has a permission of its own `plugin.json`; `false`
  for one it does not declare. Some permissions have no call that could be refused: without `playback` the plugin simply
  hears nothing, so say on your settings page why the setting cannot work. Keep what the viewer chose as it is, they may
  allow it later. The answer never changes while the plugin runs: when the viewer changes a permission the plugin starts
  again, and the page is drawn anew.

  ```svelte
  <script>
    import { app, t } from '@frameplayer/plugin';
    import { settings } from '../settings.svelte.js';
    const hears = app.allowed('playback');
  </script>

  <fp-switch label={t('mark_watched')} hint={hears ? t('mark_watched_hint') : t('allow_playback')}
    checked={hears && settings.markWatched} disabled={!hears} onchange={(e) => settings.set('markWatched', e.checked)} />
  ```
- **The way back.** Show one title as an `<fp-detail>` with `back` and `onback`: the player puts a round button in the head of
  the section's window, left of the title, with `back` as its tooltip (on a settings page, a button over the name). The
  button and Escape both send `back`, and you show the page before. Escape on a page without one ends the search, then closes the section; so does a second
  Escape on a page that stayed as it was after the first. Give each `<fp-card>` an `id`, your own name for the film, and
  the player does the rest: when the viewer comes back, the list is scrolled to where it was and the card they opened has
  the keyboard. Keep the list's films in your state rather than asking for them again, and its `label` (or a shelf's
  `title`) the same. A card that is not there any more is passed over.
- **Between two pages** the section's window stays as it is: while you show nothing but an `<fp-spinner>`, or
  only text and say `view().busy(true)`, it keeps its width, its height as a minimum and its last title, and the page
  that comes appears inside it. Any other page you draw while `busy` is on keeps the height alone: a form is narrow, and
  a page without a title of its own has none, unless it is the page that stood there. Another title's `<fp-detail>` is shown from its top. Switch `busy` off when the page is there: until then
  the window does not get lower.
- **More as the viewer scrolls** (`onend` of a grid, a list, a shelf) comes once for each number of cards. Where a page read
  may add none (the same episode in another translation, films your own filter leaves out), say what you have read in
  `page`, and `onend` comes again when it changes and the end is still near, once for each value:

  ```svelte
  <fp-list label={t('new')} busy={loading} page={cursor} onend={() => !loading && cursor && load(cursor)}>…</fp-list>
  ```

  `load` sets `cursor` to the one for the next page when the answer came, leaves it when the request failed, and to
  `null` at the last page. Where one list shows one search after another, put the words into the value as well: the same
  cursor with as many cards is otherwise the page it has asked for already.
- **Stopped for silence.** Code that runs for 2 seconds without a pause, more than 3000 messages in a second, or
  calls left unanswered for 30 seconds three times in a row end the plugin; what it drew says why. It is also stopped
  after five minutes without anything on screen or playing: keep what must last in `storage`.

The settings have the plugin's log, with what was refused and why.

## A plugin with series

Give everything below that your service knows, in what you pass to `player.open` and in every answer of `open` alike.
It is what makes the next episode start by itself and the Skip button appear, and the viewer sets up nothing.

1. **`episodes`, always.** The whole season in its order, this episode among them. It is the queue and the next episode,
   and it is also how the player finds an opening and the credits by itself: it compares the sound of two neighboring
   episodes, so one opened without a neighbor has nothing to be compared with. Only when your service cannot list
   the season, give `previous` and `next`.
2. **`skip`, when the service has the times.** It is exact, it is there from the first second, and the player downloads
   nothing to find them.
3. **`ids` with `episode`, whenever the service has them.** They cover what the sound cannot: the first minutes while the
   search still runs, an episode alone, an ending with another song each time, a recap. For anime give `mal`, `anilist`
   or `anidb`, with the episode counted in that entry (`anidb` alone does not tell a season from its later part when both have one
   number); for any other series `imdb` with `season` and `episode`. Take
   them from the service's own answer. Do not look a title up by its name: a wrong id offers another show's times.
4. **`group`, the same for the whole season**: the dub and the subtitles chosen in one episode are chosen in the rest,
   and so is "Always in this series" for its openings.

```ts
async function film(season: Season, n: number): Promise<Film> {
  const episode = season.episodes[n];
  return {
    key: episode.id,
    group: season.id,
    url: await address(episode.id),
    title: `${season.title} – ${episode.number}`,
    episodes: season.episodes.map((e) => ({ key: e.id, title: `${season.title} – ${e.number}` })),
    // Only what the service has said: a field it did not give is left out, never guessed.
    ...(season.malId ? { ids: { mal: season.malId, episode: episode.number } } : {}),
    ...(episode.opening ? { skip: { intro: episode.opening } } : {}),
  };
}
```

Use one such function for a press on a card and for `open({ key })`, so that an episode started from the queue or from the
history knows as much as one started from your page. To see what the player made of it, play an episode and read the
`[skip]` lines of the player's own log (Settings → About → Report a problem → Log files): they say what was found, where it came from and why a button was not pressed.
