export const SITE_URL = 'https://frameplayer.app';
export const REPO_URL = 'https://github.com/frameplayer/frame-player';

/// The site's page with every way to support the project; English lives at the root.
export function supportUrl(lang: 'ru' | 'en' | 'zh'): string {
  return lang === 'en' ? `${SITE_URL}/support` : `${SITE_URL}/${lang}/support`;
}
