/*
  Numbers on the version 2 page, as the page's language writes them: the
  digits from Intl, the unit and its spacing from the dictionary (`v2.fmt`):
  "6.2 %" in English, "6,2 %" with a non-breaking space in Russian, "6.2%"
  in Chinese.
*/
import { LOCALE_META, fill, type Locale, type Strings } from '../../i18n/index.ts'

export function v2Format(lang: Locale, fmt: Strings['v2']['fmt']) {
  const intl = LOCALE_META[lang].intl
  /* Russian sets a four-digit number solid ("1348 МБ") and groups from five
     digits up; English and Chinese group from four ("1,348"). */
  const whole = new Intl.NumberFormat(intl, { useGrouping: lang === 'ru' ? 'min2' : 'always' })
  const tenth = new Intl.NumberFormat(intl, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  return {
    /** A measurement with its unit: one decimal for a percentage, whole megabytes. */
    num: (n: number, unit: '%' | 'MB') =>
      unit === 'MB' ? fill(fmt.megabytes, { n: whole.format(n) }) : fill(fmt.percent, { n: tenth.format(n) }),
    /** A plain number in the page's language, for a value inside one of the app's own strings. */
    decimal: (n: number) => n.toLocaleString(intl),
    /** The time left, as the bar shows it in place of the length. */
    left: (t: string) => fill(fmt.left, { t }),
  }
}
