import type { APIRoute } from 'astro'
import { DEFAULT_LOCALE, enabledLocales, type Locale } from '../../../i18n/index.ts'
import { listedPlugins } from '../../../plugins.ts'
import { pluginMarkdown } from '../../../plugins-md.ts'

export const getStaticPaths = async () => {
  const plugins = await listedPlugins()
  return enabledLocales()
    .filter((lang) => lang !== DEFAULT_LOCALE)
    .flatMap((lang) => plugins.map((plugin) => ({ params: { lang, id: plugin.id }, props: { plugin } })))
}

export const GET: APIRoute = ({ params, props, site }) => pluginMarkdown(props.plugin, params.lang as Locale, site!)
