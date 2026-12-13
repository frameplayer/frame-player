import { describe, expect, it } from 'vitest';

import { headerList, loadOptions, quoted, readOpen } from './mpv-options';
import type { Access } from './origin';

const access: Access = { hosts: ['media.example.com'], origins: ['http://192.168.1.20:8096'] };
const open = (args: Record<string, unknown>) => readOpen({ key: 'item-1', url: 'http://192.168.1.20:8096/Videos/1/stream.mkv', ...args }, access, 'Shelf');

describe('what a plugin says about the film it opens', () => {
  it('is an address it may reach, and nothing else plays', () => {
    expect(open({}).url).toBe('http://192.168.1.20:8096/Videos/1/stream.mkv');
    expect(open({ url: 'https://media.example.com/a.mp4' }).url).toBe('https://media.example.com/a.mp4');
    for (const url of ['https://elsewhere.example.net/a.mp4', 'file:///etc/passwd', '/Users/anna/film.mkv', 'http://media.example.com/a.mp4', 'memory://x', 'av://lavfi:testsrc', 'edl://x', 7, undefined]) {
      expect(() => open({ url }), String(url)).toThrow();
    }
  });

  it('has a key, and a title that falls back to the plugin’s name', () => {
    expect(() => open({ key: '' })).toThrow();
    expect(() => open({ key: 'k'.repeat(201) })).toThrow();
    expect(open({}).title).toBe('Shelf');
    expect(open({ title: '  A film\n(2021)  ' }).title).toBe('A film (2021)');
    expect(open({ title: 'x'.repeat(500) }).title.length).toBe(300);
  });

  it('starts where it is told, from a sane number', () => {
    expect(open({ startAt: 754.2 }).startAt).toBe(754.2);
    for (const startAt of [-5, Number.NaN, Infinity, '754', null]) expect(open({ startAt }).startAt, String(startAt)).toBe(0);
  });

  it('carries headers of its own, and none of the connection’s', () => {
    expect(open({ headers: { Authorization: 'MediaBrowser Client="x", Token="t"', 'X-A': '1' } }).headers).toEqual({ Authorization: 'MediaBrowser Client="x", Token="t"', 'X-A': '1' });
    for (const headers of [{ Host: 'x' }, { Range: 'bytes=0-' }, { 'Proxy-Authorization': 'x' }, { 'Bad Name': 'x' }, { 'X-A': 'a\r\nX-B: b' }, { 'X-A': 5 }, { 'X-A': 'v'.repeat(2001) }, Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`X-${i}`, '1']))]) {
      expect(() => open({ headers }), JSON.stringify(headers).slice(0, 60)).toThrow();
    }
  });

  it('chooses tracks by their place, or leaves them to the player', () => {
    expect(open({ audioTrack: 2, subtitleTrack: false })).toMatchObject({ audioTrack: 2, subtitleTrack: false });
    expect(open({ audioTrack: 0, subtitleTrack: 'eng' })).toMatchObject({ audioTrack: null, subtitleTrack: null });
    expect(open({ audioTrack: 1.5, subtitleTrack: 3 })).toMatchObject({ audioTrack: null, subtitleTrack: 3 });
  });
});

describe('mpv’s options for the file', () => {
  it('are a handful, each value length-prefixed so that nothing in it is syntax', () => {
    expect(quoted('abc')).toBe('%3%abc');
    // Bytes, not characters.
    expect(quoted('é,=%')).toBe('%5%é,=%');
    const options = loadOptions(open({ title: 'A, B = C %5%x,script=evil.lua', startAt: 754.25, audioTrack: 2, subtitleTrack: false }));
    expect(options).toBe('force-media-title=%29%A, B = C %5%x,script=evil.lua,ytdl=%2%no,start=%7%754.250,aid=%1%2,sid=%2%no');
  });

  it('leave out what was not asked for', () => {
    expect(loadOptions(open({}))).toBe('force-media-title=%5%Shelf,ytdl=%2%no');
    expect(loadOptions(open({ startAt: 0.4 }))).not.toContain('start=');
    expect(loadOptions(open({ subtitleTrack: 3 }))).toContain('sid=%1%3');
  });

  it('write headers as one list, a comma inside a value escaped', () => {
    expect(headerList({ Authorization: 'MediaBrowser Client="x", Token="t"', 'X-Path': 'a\\b' })).toBe('Authorization: MediaBrowser Client="x"\\, Token="t",X-Path: a\\\\b');
    const options = loadOptions(open({ headers: { Authorization: 'MediaBrowser Token="t"' } }));
    expect(options).toContain('http-header-fields=%37%Authorization: MediaBrowser Token="t"');
  });
});
