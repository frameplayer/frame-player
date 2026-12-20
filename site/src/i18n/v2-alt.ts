/*
  The joke edition of the version 2 page, at /v2-alt, /ru/v2-alt and
  /zh/v2-alt: the same page, the same sections and mocks, with some of its
  words swapped. Only the lines that differ live here — everything else is the
  dictionaries' `v2` branch, so a change to the real page reaches this one by
  itself. A language with nothing here reads exactly as /v2 does.

  A string here must keep the placeholders of the one it replaces, and a list
  its length; anything else is ignored in favour of the real line (`merge` in
  index.ts). Out of the index and the sitemap, unlike /v2.
*/
import type { Locale } from './locales.ts'
import type { Strings } from './en.ts'

type Deep<T> = T extends readonly (infer U)[] ? Deep<U>[] : T extends object ? { [K in keyof T]?: Deep<T[K]> } : T

export const V2_ALT_PATH = '/v2-alt'

export const V2_ALT: Partial<Record<Locale, Deep<Strings['v2']>>> = {
  ru: {
    meta: {
      title: 'Frame Player 2 Beta, версия без\u00a0цензуры',
      description:
        'Тот\u00a0же видеоплеер, но\u00a0с\u00a0понтами: стекло, которое подглядывает за\u00a0фильмом, и\u00a0окно, которое успевает ' +
        'за\u00a0вашими шаловливыми ручками. Нативный и\u00a0поэтому не\u00a0жрёт. Windows и\u00a0macOS, бесплатно и\u00a0с\u00a0открытым кодом.',
      imageAlt: 'Frame Player 2 Beta: тот\u00a0же плеер, но\u00a0с\u00a0понтами. Нативный и\u00a0поэтому не\u00a0жрёт.',
    },
    nav: { cta: 'Дайте две' },
    hero: { headline: 'Тот же плеер,|но с понтами.' },
    bench: { title: 'Нативный. И поэтому не жрёт.' },
    skip: { title: 'Пропуск заставок. Жизнь и так коротка.' },
    escape: { title: 'Меню наконец сбежали из окна.' },
    mini: { title: 'Три причины не работать.' },
    float: { title: 'Панель — куда швырнёте.' },
    upscale: { title: '480p, но с самоуважением.' },
    look: { title: 'Выберите дизайн. Потом передумайте.' },
    glass: { title: 'Стекло, которое подглядывает за фильмом.' },
    hdr: { title: 'Фильм слепит, панель терпит.' },
    motion: { title: 'Окно, которое успевает за вашими шаловливыми ручками.' },
    grid: { title: 'Окно новое. Баги — тоже.' },
    beside: { title: 'Новая версия, и бывшую бросать не надо.' },
    final: { title: 'Дрочить.' },
  },
}
