<script>
  import { player, t, toast } from '@frameplayer/plugin';
  import { ARCHIVE, ask, play } from '../archive.js';

  const GENRES = ['Drama', 'Comedy', 'Mystery', 'Adventure', 'Documentary'];

  let tab = $state('all');
  let words = $state('');
  let genre = $state('');
  let films = $state.raw([]);
  let total = $state(0);
  let loading = $state(false);
  let failed = $state(false);
  let open = $state.raw(null);
  /** The viewer's list, `null` until it is known. */
  let kept = $state.raw(null);
  let listFailed = $state(false);
  /** The films being kept or let go now. */
  let keeping = $state.raw([]);
  /** What the server took since the list last came, by film: known even while the list is not. */
  let confirmed = $state.raw({});

  const inList = (film) => !!(Object.hasOwn(confirmed, film.id) ? confirmed[film.id] : kept?.some((f) => f.id === film.id));
  const isKept = $derived(!!open && inList(open));

  // Each question has a number: an answer, or a failure, that is not the last one's is nobody's.
  let asked = 0;
  let search = $state(0);
  // The question the films on screen answer, `null` until its first page came: the next page is asked only of it.
  let shown = null;
  const question = () => `q=${encodeURIComponent(words.trim())}&genre=${genre}`;
  async function load(from) {
    const of = question();
    if (from && of !== shown) return;
    const mine = ++asked;
    loading = true;
    failed = false;
    try {
      const page = await ask(`/films?${of}&from=${from}`);
      if (mine !== asked) return;
      total = page.total;
      films = from ? [...films, ...page.films] : page.films;
      if (!from) {
        search = mine;
        shown = of;
      }
    } catch {
      if (mine === asked) failed = true;
    } finally {
      if (mine === asked) loading = false;
    }
  }

  let lists = 0;
  async function list() {
    const mine = ++lists;
    listFailed = false;
    try {
      const { films } = await ask('/list');
      if (mine === lists) {
        kept = films;
        confirmed = {};
      }
    } catch {
      if (mine === lists) listFailed = true;
    }
  }

  // One press at a time for a film: a second one before the answer would ask for the same again. And the film is the one
  // that was pressed, on its page or in its card's menu, whatever is open by the time the answer comes.
  // What the server took is shown at once: a list that then fails to come must not leave the old button behind.
  async function keep(film) {
    const { id, title } = film;
    if (keeping.includes(id)) return;
    const on = !inList(film);
    keeping = [...keeping, id];
    try {
      await ask(`/list/${id}`, on ? 'PUT' : 'DELETE');
      confirmed = { ...confirmed, [id]: on };
      if (kept) kept = on ? [...kept.filter((f) => f.id !== id), film] : kept.filter((f) => f.id !== id);
      void toast(t(on ? 'kept' : 'let_go', { title }));
      // Not waited for: the next press on the film is taken while the list is on its way.
      void list();
    } catch {
      // The press did nothing, and the viewer is told so: the button stays as it was.
      void toast(t('failed'));
    } finally {
      keeping = keeping.filter((one) => one !== id);
    }
  }

  // The words and the genre are read here, so the list is asked for again when either changes.
  $effect(() => {
    void [words, genre];
    // An answer already on its way is for the words before, and so is the next page of what is on screen.
    asked++;
    shown = null;
    loading = false;
    const timer = setTimeout(() => load(0), 150);
    return () => clearTimeout(timer);
  });
  $effect(() => void list());
</script>

{#snippet cards(of)}
  {#each of as film (film.id)}
    <fp-card id={film.id} title={film.title} subtitle={String(film.year)} image={ARCHIVE + film.art} onpress={() => (open = film)}
      menu={[{ id: 'keep', icon: inList(film) ? 'check' : 'plus', label: t(inList(film) ? 'let' : 'keep') }]} onmenu={() => keep(film)} />
  {/each}
{/snippet}

{#if open}
  <fp-detail
    title={open.title}
    facts={[String(open.year), open.genre, t('minutes', { minutes: open.minutes })]}
    text={open.about}
    image={ARCHIVE + open.art}
    actions={[{ id: 'keep', icon: isKept ? 'check' : 'plus', label: t('my_list'), on: isKept, busy: keeping.includes(open.id) }]}
    onaction={() => keep(open)}
    back={t('back')}
    onback={() => (open = null)}
  >
    <fp-row gap="s">
      <fp-button kind="primary" icon="play" onpress={() => player.open(play(open))}>{t('play')}</fp-button>
    </fp-row>
    <fp-divider />
    <fp-text tone="faint" size="s">{t('rights')}</fp-text>
    <fp-image src={ARCHIVE + open.art} alt={t('poster')} shape="wide" size="l" />
  </fp-detail>
{:else}
  <fp-tabs label={t('parts')} value={tab} choices={[{ value: 'all', label: t('all') }, { value: 'list', label: t('my_list') }]} onchange={(e) => (tab = e.value)}>
    {#if tab === 'all'}
      <fp-row align="end">
        <fp-input label={t('search')} value={words} kind="search" oninput={(e) => (words = e.value)} />
        <fp-select label={t('genre')} value={genre} choices={[{ value: '', label: t('any') }, ...GENRES.map((g) => ({ value: g, label: t(`genre.${g}`) }))]} onchange={(e) => (genre = e.value)} />
      </fp-row>
      {#if failed}
        <fp-message kind="error" title={t('failed')}><fp-button icon="refresh" onpress={() => load(0)}>{t('again')}</fp-button></fp-message>
      {:else if !loading && films.length === 0}
        <fp-message icon="search" title={t('nothing')} />
      {:else}
        <!-- A new grid for each search: one tells of its end once for a length, and the next films may be as many. -->
        {#key search}
          <fp-grid label={t('all')} busy={loading} onend={() => !loading && films.length < total && load(films.length)}>{@render cards(films)}</fp-grid>
        {/key}
      {/if}
    {:else if listFailed}
      <fp-message kind="error" title={t('failed')}><fp-button icon="refresh" onpress={list}>{t('again')}</fp-button></fp-message>
    {:else if !kept}
      <fp-spinner />
    {:else if kept.length}
      <fp-grid label={t('my_list')}>{@render cards(kept)}</fp-grid>
    {:else}
      <fp-message icon="pin" title={t('list_empty')} text={t('list_empty_text')} />
    {/if}
  </fp-tabs>
{/if}
