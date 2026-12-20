/**
 * What the page knows of a plugin: its package's manifest, and the viewer's record of it.
 *
 * Both come from the host, which checked the package. They are read again here (`manifest.ts`)
 * before anything is granted on their word.
 */

export const PERMISSIONS = [
  'net',
  'storage',
  'storage.synced',
  'secrets',
  'player.open',
  'playback',
  'catalog.open',
  'toast',
  'image',
  'browser',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export interface PermissionEntry {
  name: Permission;
  /** A key of the plugin's own locales. */
  reason?: string;
  /** The plugin runs without it: in a player that does not know it, and until the viewer gives it. */
  optional?: boolean;
}

export interface Manifest {
  /** Also the isolate's name and its partition. */
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  api: 1;
  /** `api.example.org`, `*.example.org`, `h.example.org:8443`; https only. */
  hosts: string[];
  /** Spelled as `hosts`: the player loads films, subtitles and pictures from them, and the plugin's script fetches nothing. */
  mediaHosts?: string[];
  /** May ask for addresses the viewer gives. */
  userHosts?: boolean;
  permissions: PermissionEntry[];
  sections?: { id: string; title: string; search?: boolean }[];
  settings?: boolean;
  /** Path data of the plugin's mark, in a 24 by 24 box. */
  glyph?: string;
  /** The plugin's coloured icon, a PNG as a data URL (`look.ts`). */
  icon?: string;
  /** The plugin's colour, `#rrggbb` in lower case. */
  accent?: string;
}

/** A plugin's words: language → key → text. */
export type Locales = Record<string, Record<string, string>>;

export type Level = 'vm' | 'process';

/** One installed plugin, as the host lists it. */
export interface PluginRecord {
  manifest: Manifest;
  locales: Locales;
  /** Of the package as it is on disk. */
  hash: string;
  /** The viewer agreed to these very files. */
  approved: boolean;
  on: boolean;
  level: Level;
  /** Addresses the viewer granted, as `originOf` spells them. */
  origins: string[];
  /** For a granted name, the addresses of the viewer's network it was shown to lead to, as origins in digits. */
  addresses?: Record<string, string[]>;
  /** The certificates the viewer accepted for a granted `https` origin the system does not trust: SHA-256, 64 small hex digits. */
  pins?: Record<string, string[]>;
  /** Optional permissions the viewer has not given: declared, and not had. */
  refused?: Permission[];
  /** Why it cannot run whatever the viewer decides, in words for its author. */
  problem?: string;
  /** Where it was installed from; `dev` for a developer's folder. */
  from?: string;
  /** Installed from the catalog, by the host's word. */
  catalog?: boolean;
  dev?: boolean;
}

/** A package looked at before it is installed. */
export interface PluginInspection {
  manifest: Manifest;
  locales: Locales;
  hash: string;
  from?: string;
  /** What is installed under the same id. */
  installed: PluginRecord | null;
  /** The host's value for that record, which a file's installation is held to (`install`); a download's
   *  is held by the host with its ticket. */
  incumbent?: string;
}

/** The code, given out only for a plugin that is on and approved. */
export interface PluginCode {
  code: string;
  locales: Locales;
  hash: string;
}
