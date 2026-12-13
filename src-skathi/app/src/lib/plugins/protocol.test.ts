import { describe, expect, it } from 'vitest';

import { MAX_MESSAGE, readMessage, writeMessage } from './protocol';

const read = (message: unknown) => readMessage(JSON.stringify(message));

describe('a worker’s message', () => {
  it('is read when it is one of the messages, with only the fields that message has', () => {
    expect(read({ t: 'boot', extra: 1 })).toEqual({ t: 'boot' });
    expect(read({ t: 'ready', handles: ['view', 7, 'action'] })).toEqual({ t: 'ready', handles: ['view', 'action'] });
    expect(read({ t: 'failed', stage: 'sandbox', error: 'fetch' })).toEqual({ t: 'failed', stage: 'sandbox', error: 'fetch' });
    expect(read({ t: 'failed', stage: 'anything', error: 5 })).toEqual({ t: 'failed', stage: 'load', error: '5' });
    expect(read({ t: 'log', level: 'shout', text: 'x' })).toEqual({ t: 'log', level: 'info', text: 'x' });
    expect(read({ t: 'call', n: 3, method: 'net.fetch', args: { url: 'x' }, as: 'host' })).toEqual({ t: 'call', n: 3, method: 'net.fetch', args: { url: 'x' } });
    expect(read({ t: 'reply', n: 4, ok: true, value: [1] })).toEqual({ t: 'reply', n: 4, ok: true, value: [1], error: '' });
    expect(read({ t: 'reply', n: 4, ok: 'yes', error: 'no' })).toEqual({ t: 'reply', n: 4, ok: false, value: null, error: 'no' });
  });

  it('is dropped when it is anything else', () => {
    for (const bad of [null, 5, 'text', [], { t: 'result', n: 1, ok: true }, { t: 'init', code: 'x' }, { t: 'call', n: 0, method: 'x' }, { t: 'call', n: 1.5, method: 'x' }, { t: 'call', n: 1 }, { t: 'call', n: 1, method: 'x'.repeat(65) }, { t: 'reply' }, {}]) {
      expect(read(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(readMessage({ t: 'boot' })).toBeNull();
    expect(readMessage('{ not json')).toBeNull();
    expect(readMessage(new Uint8Array(4))).toBeNull();
  });

  it('is dropped unread over the size limit, and long words are cut', () => {
    expect(readMessage(JSON.stringify({ t: 'log', text: 'x'.repeat(MAX_MESSAGE) }))).toBeNull();
    const long = read({ t: 'log', level: 'error', text: 'x'.repeat(10_000) });
    expect(long?.t === 'log' && long.text.length).toBe(4000);
  });
});

describe('a message for the worker', () => {
  it('is text, or nothing when it is too large', () => {
    expect(writeMessage({ t: 'event', name: 'locale', data: 'ru' })).toBe('{"t":"event","name":"locale","data":"ru"}');
    expect(writeMessage({ t: 'result', n: 1, ok: true, value: 'x'.repeat(MAX_MESSAGE) })).toBeNull();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(writeMessage({ t: 'event', name: 'x', data: loop })).toBeNull();
  });
});
