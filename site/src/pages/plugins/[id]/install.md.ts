import type { APIRoute } from 'astro'
import { DEFAULT_LOCALE } from '../../../i18n/index.ts'
import { listedPlugins } from '../../../plugins.ts'
import { installMarkdown } from '../../../plugins-md.ts'

export const getStaticPaths = async () => (await listedPlugins()).map((plugin) => ({ params: { id: plugin.id }, props: { plugin } }))

export const GET: APIRoute = ({ props, site }) => installMarkdown(props.plugin, DEFAULT_LOCALE, site!)
