// Version 1's data, read where it left it (`src-skathi/src/import_v1.rs`). The host only reads, and only from
// a copy of version 1's store; what is done with the values is the page's (`lib/import-v1/`).
import { call } from './calls';
import { importV1 } from './native';

export interface Version1 {
  id: string;
  kind: 'installed' | 'portable';
  folder: string;
  /** Nothing can be read until it quits. */
  running: boolean;
}

/** The page's stored entries by key, and the files by count. */
export interface Version1Data {
  entries: Record<string, string>;
  files: { fonts: number; fontBytes: number; options: number; apiKey: boolean };
}

export function findVersion1(): Promise<Version1[]> {
  return call('importV1.find', async () => (importV1 ? await importV1.importFind() : []));
}

/** Null when there is none at that folder. */
export function version1At(folder: string): Promise<Version1 | null> {
  return call('importV1.at', async () => (importV1 ? await importV1.importAt(String(folder ?? '')) : null));
}

/** Refused with `running` while version 1 has its store open. */
export function readVersion1(id: string): Promise<Version1Data> {
  return call('importV1.read', async () => {
    if (!importV1) throw 'not_found';
    const { entries, files } = await importV1.importRead(id);
    return { entries: Object.fromEntries(entries), files };
  });
}

/** The subtitle fonts, its mpv.conf's options, its OpenSubtitles key. */
export function copyVersion1Files(id: string, what: { fonts: boolean; options: boolean; apiKey: boolean }): Promise<{ fonts: number; options: number; apiKey: boolean; failed: number }> {
  return call('importV1.files', async () => {
    if (!importV1) throw 'not_found';
    return importV1.importFiles(id, what.fonts, what.options, what.apiKey);
  });
}
