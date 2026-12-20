/**
 * The host's answers (`native:plugins`, typed in `$host/plugins`) as the page's own records.
 *
 * Structural: it names the fields it reads and imports nothing of the host, so its test needs none.
 * What comes out is read once more by `runtime.svelte.ts` before anything is granted on it.
 */
import type { PluginCode, Locales, Permission, PluginRecord } from './types';

export interface HostLabels {
  name: string | null;
  description: string | null;
  sections: Record<string, string>;
  reasons: Record<string, string>;
}

export interface HostInfo {
  id: string;
  name: string;
  version: string;
  api: number;
  author: string;
  description: string;
  hosts: string[];
  userHosts: boolean;
  mediaHosts?: string[];
  permissions: { name: Permission; reason?: string; optional: boolean; granted: boolean }[];
  sections: { id: string; title: string; search: boolean }[];
  settings: boolean;
  glyph: string | null;
  icon: string | null;
  accent: string | null;
  labels: Record<string, HostLabels>;
  hash: string;
  enabled: boolean;
  approved: boolean;
  origins: string[];
  addresses?: Record<string, string[]>;
  pins?: Record<string, string[]>;
  level: 'vm' | 'process';
  source: { kind: 'file'; name: string } | { kind: 'dev'; path: string } | { kind: 'link' | 'catalog'; url: string } | null;
  error: string | null;
}

/** The words the manifest itself needs, under the keys a package keeps them by (`words.ts`). */
function localesOf(labels: Record<string, HostLabels>): Locales {
  const out: Locales = {};
  for (const [lang, words] of Object.entries(labels ?? {})) {
    out[lang] = {
      ...words.reasons,
      ...(words.name ? { 'manifest.name': words.name } : {}),
      ...(words.description ? { 'manifest.description': words.description } : {}),
      ...Object.fromEntries(Object.entries(words.sections ?? {}).map(([id, title]) => [`section.${id}`, title])),
    };
  }
  return out;
}

/** What "Installed from" says: a file's name, a developer's folder, the address a link or the catalog downloaded it from. */
const fromOf = (source: NonNullable<HostInfo['source']>): string =>
  source.kind === 'file' ? source.name : source.kind === 'dev' ? source.path : source.url;

export function recordOf(info: HostInfo): PluginRecord {
  // Nothing is said to be granted for files nobody approved yet: the consent sheet asks about those.
  const refused = info.permissions.filter((p) => p.optional && !p.granted).map((p) => p.name);
  return {
    manifest: {
      id: info.id,
      name: info.name,
      version: info.version,
      author: info.author,
      description: info.description,
      api: info.api as 1,
      hosts: info.hosts,
      userHosts: info.userHosts,
      ...(info.mediaHosts?.length ? { mediaHosts: info.mediaHosts } : {}),
      permissions: info.permissions.map(({ name, reason, optional }) => ({ name, ...(reason ? { reason } : {}), ...(optional ? { optional } : {}) })),
      sections: info.sections,
      settings: info.settings,
      ...(info.glyph ? { glyph: info.glyph } : {}),
      ...(info.icon ? { icon: info.icon } : {}),
      ...(info.accent ? { accent: info.accent } : {}),
    },
    locales: localesOf(info.labels),
    hash: info.hash,
    approved: info.approved,
    on: info.enabled,
    level: info.level,
    origins: info.origins,
    ...(info.addresses && Object.keys(info.addresses).length ? { addresses: info.addresses } : {}),
    ...(info.pins && Object.keys(info.pins).length ? { pins: info.pins } : {}),
    ...(refused.length ? { refused } : {}),
    ...(info.error ? { problem: info.error } : {}),
    ...(info.source ? { from: fromOf(info.source) } : {}),
    ...(info.source?.kind === 'catalog' ? { catalog: true } : {}),
    ...(info.source?.kind === 'dev' ? { dev: true } : {}),
  };
}

export const codeOf = (code: { main: string; locales: Locales; hash: string }): PluginCode => ({ code: code.main, locales: code.locales, hash: code.hash });
