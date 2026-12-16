import { beforeEach, describe, expect, it } from 'vitest';

import { APP_NAME } from '$lib/app-name';
import { setLocale, t } from '$lib/i18n.svelte';

import { failureOf, sayPluginError } from './failure';

beforeEach(() => setLocale('en'));

const told = (kind: object) => `plugin-failure:${JSON.stringify(kind)}`;

describe('a failure of the catalog or a download', () => {
  it('reads the kind the host sent, with its host or id', () => {
    expect(failureOf(told({ kind: 'catalogUnavailable' }))).toEqual({ kind: 'catalogUnavailable' });
    expect(failureOf(told({ kind: 'refused', host: 'plugins.example.com', status: 404 }))).toEqual({ kind: 'refused', host: 'plugins.example.com', status: 404 });
    expect(failureOf(told({ kind: 'notListed', id: 'org.example.shelf' }))).toEqual({ kind: 'notListed', id: 'org.example.shelf' });
    expect(failureOf('the package has no manifest')).toBeNull();
  });

  it('says a catalog that is not there apart from one that cannot be believed', () => {
    const unavailable = sayPluginError(told({ kind: 'catalogUnavailable' }));
    const unverified = sayPluginError(told({ kind: 'catalogUnverified' }));
    expect(unavailable).toBe(t('plugin.fail_catalog_unavailable', { app: APP_NAME }));
    expect(unverified).toBe(t('plugin.fail_catalog_unverified', { app: APP_NAME }));
    expect(unavailable).not.toBe(unverified);
    expect(unavailable).not.toMatch(/answered|404/);
  });

  it('keeps naming the host a download failed at, in the viewer’s language', () => {
    expect(sayPluginError(told({ kind: 'refused', host: 'plugins.example.com', status: 404 }))).toBe('plugins.example.com did not give the plugin (error 404).');
    setLocale('ru');
    expect(sayPluginError(told({ kind: 'unreachable', host: 'plugins.example.com' }))).toContain('plugins.example.com');
    expect(sayPluginError(told({ kind: 'privateAddress', host: '192.168.0.10' }))).toBe(t('plugin.fail_private', { host: '192.168.0.10' }));
  });

  it('says another running copy holds the plugins, and that nothing changed', () => {
    const locked = told({ kind: 'locked' });
    expect(failureOf(locked)).toEqual({ kind: 'locked' });
    expect(sayPluginError(locked)).toBe(t('plugin.fail_locked', { app: APP_NAME }));
    // A disk that refuses the lock is not another player: not "try again in a moment".
    const unwritable = told({ kind: 'unwritable' });
    expect(failureOf(unwritable)).toEqual({ kind: 'unwritable' });
    expect(sayPluginError(unwritable)).toBe(t('plugin.fail_unwritable', { app: APP_NAME }));
  });

  it('says an installed plugin changed under its sheet, by its id', () => {
    const changed = told({ kind: 'changed', id: 'org.example.shelf' });
    expect(failureOf(changed)).toEqual({ kind: 'changed', id: 'org.example.shelf' });
    expect(sayPluginError(changed)).toBe(t('plugin.fail_changed', { app: APP_NAME, id: 'org.example.shelf' }));
  });

  it('says a whole download that ran out of time without a host', () => {
    expect(sayPluginError(told({ kind: 'slow', host: '' }))).toBe(t('plugin.fail_slow_download'));
    expect(sayPluginError(told({ kind: 'slow', host: 'plugins.example.com' }))).toBe(t('plugin.fail_slow', { host: 'plugins.example.com' }));
  });

  it('never shows the wire to the viewer, whatever a later host sends', () => {
    for (const message of [told({ kind: 'somethingNew' }), 'plugin-failure:{not json', told({ kind: 'refused' })]) {
      expect(sayPluginError(message)).not.toContain('plugin-failure');
    }
    expect(sayPluginError(told({ kind: 'somethingNew' }))).toBe(t('plugin.fail_other'));
  });

  it('says a version older than the installed one with both versions, in the viewer’s language', () => {
    const older = told({ kind: 'older', id: 'org.example.shelf', version: '1.0.0', installed: '2.0.0' });
    expect(failureOf(older)).toEqual({ kind: 'older', id: 'org.example.shelf', version: '1.0.0', installed: '2.0.0' });
    setLocale('ru');
    expect(sayPluginError(older)).toBe(t('plugin.fail_older', { id: 'org.example.shelf', version: '1.0.0', installed: '2.0.0' }));
    expect(sayPluginError(older)).toContain('2.0.0');
  });

  it('passes anything else as it came', () => {
    expect(sayPluginError('the package has no manifest')).toBe('the package has no manifest');
  });
});
