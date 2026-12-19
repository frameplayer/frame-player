/**
 * What the host says when the catalog or a download fails (`src/plugins/failure.rs`): a kind, and the
 * host or the id it concerns, after `plugin-failure:`. Said here in the viewer's language; the host's
 * own sentence, with its address and its cause, is in the log.
 *
 * A download from a link keeps naming the host it failed at: which server refused is the viewer's cue.
 * Anything else the host says (a package that cannot be read, a disk) passes as it came.
 */
import { APP_NAME } from '$lib/app-name';
import { t } from '$lib/i18n.svelte';

export const FAILURE_PREFIX = 'plugin-failure:';

export type PluginFailure =
  | { kind: 'catalogUnavailable' | 'catalogUnverified' | 'catalogOutdated' | 'catalogMismatch' }
  | { kind: 'notListed' | 'devFolder' | 'changed' | 'catalogChanged'; id: string }
  | { kind: 'unreachable' | 'badRedirect' | 'slow' | 'privateAddress'; host: string }
  | { kind: 'noRelease' | 'manyPackages'; repository: string }
  | { kind: 'refused'; host: string; status: number }
  | { kind: 'tooLarge'; host: string; mib: number }
  | { kind: 'older'; id: string; version: string; installed: string }
  | { kind: 'notHttps' | 'credentials' | 'badAddress' | 'noHash' | 'mismatch' | 'badPackage' | 'busy' | 'gone' | 'locked' | 'unwritable' }
  /** A kind of a later host than this page knows. */
  | { kind: 'other' };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The failure a host's message carries; null for a message that is not one. */
export function failureOf(message: string): PluginFailure | null {
  if (!message.startsWith(FAILURE_PREFIX)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(message.slice(FAILURE_PREFIX.length));
  } catch {
    return { kind: 'other' };
  }
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  switch (r.kind) {
    case 'catalogUnavailable':
    case 'catalogUnverified':
    case 'catalogOutdated':
    case 'catalogMismatch':
    case 'notHttps':
    case 'credentials':
    case 'badAddress':
    case 'noHash':
    case 'mismatch':
    case 'badPackage':
    case 'busy':
    case 'gone':
    case 'locked':
    case 'unwritable':
      return { kind: r.kind };
    case 'notListed':
    case 'devFolder':
    case 'changed':
    case 'catalogChanged':
      return { kind: r.kind, id: str(r.id) };
    case 'unreachable':
    case 'badRedirect':
    case 'slow':
    case 'privateAddress':
      return { kind: r.kind, host: str(r.host) };
    case 'noRelease':
    case 'manyPackages':
      return { kind: r.kind, repository: str(r.repository) };
    case 'refused':
      return { kind: 'refused', host: str(r.host), status: num(r.status) };
    case 'tooLarge':
      return { kind: 'tooLarge', host: str(r.host), mib: num(r.mib) };
    case 'older':
      return { kind: 'older', id: str(r.id), version: str(r.version), installed: str(r.installed) };
    default:
      return { kind: 'other' };
  }
}

/** One failure in the viewer's words. */
export function sayFailure(f: PluginFailure): string {
  const app = APP_NAME;
  switch (f.kind) {
    case 'catalogUnavailable':
      return t('plugin.fail_catalog_unavailable', { app });
    case 'catalogUnverified':
      return t('plugin.fail_catalog_unverified', { app });
    case 'catalogOutdated':
      return t('plugin.fail_catalog_outdated', { app });
    case 'catalogMismatch':
      return t('plugin.fail_catalog_mismatch');
    case 'catalogChanged':
      return t('plugin.fail_catalog_changed');
    case 'notListed':
      return t('plugin.fail_not_listed', { app, id: f.id });
    case 'devFolder':
      return t('plugin.fail_dev_folder', { id: f.id });
    case 'changed':
      return t('plugin.fail_changed', { app, id: f.id });
    case 'older':
      return t('plugin.fail_older', { id: f.id, version: f.version, installed: f.installed });
    case 'unreachable':
      return t('plugin.fail_unreachable', { host: f.host });
    case 'badRedirect':
      return t('plugin.fail_bad_redirect', { host: f.host });
    case 'slow':
      return f.host ? t('plugin.fail_slow', { host: f.host }) : t('plugin.fail_slow_download');
    case 'privateAddress':
      return t('plugin.fail_private', { host: f.host });
    case 'refused':
      return t('plugin.fail_refused', { host: f.host, status: f.status });
    case 'tooLarge':
      return t('plugin.fail_too_large', { host: f.host, mib: f.mib });
    case 'noRelease':
      return t('plugin.fail_no_release', { repository: f.repository });
    case 'manyPackages':
      return t('plugin.fail_many_packages', { repository: f.repository });
    case 'notHttps':
      return t('plugin.fail_not_https');
    case 'credentials':
      return t('plugin.fail_credentials');
    case 'badAddress':
      return t('plugin.fail_bad_address');
    case 'noHash':
      return t('plugin.fail_no_hash');
    case 'mismatch':
      return t('plugin.fail_mismatch');
    case 'badPackage':
      return t('plugin.fail_bad_package');
    case 'busy':
      return t('plugin.fail_busy');
    case 'gone':
      return t('plugin.fail_gone');
    case 'locked':
      return t('plugin.fail_locked', { app });
    case 'unwritable':
      return t('plugin.fail_unwritable', { app });
    case 'other':
      return t('plugin.fail_other');
  }
}

/** A host's message for the viewer: a failure in their words, anything else as it came. */
export function sayPluginError(message: string): string {
  const failure = failureOf(message);
  return failure ? sayFailure(failure) : message;
}
