import { describe, expect, it } from 'vitest';

import { addressesOf, cleanLine, headerList, loadOptions, loggedForms, mpvAddress, quoted, readOpen } from './film';

const access = { hosts: ['media.example.com'], origins: ['http://192.168.1.20:8420'] };
const open = (over: Record<string, unknown> = {}) => readOpen({ key: 'k', url: 'https://media.example.com/a.mkv', title: 'A film', ...over }, access, 'Plugin');

describe('a film a plugin opens', () => {
  it('is read field by field, and the rest is dropped', () => {
    const r = open({ source: 'home', group: 'season-1', startAt: 12.5, audio: 2, subtitle: false, options: 'script=x', vo: 'null' });
    expect(r).toEqual({
      key: 'k', source: 'home', group: 'season-1', url: 'https://media.example.com/a.mkv', title: 'A film', headers: {},
      startAt: 12.5, resume: null, audio: 2, subtitle: false, subtitles: [], chapters: [], skip: {},
    });
    expect(open({ title: ' \n ' }).title).toBe('Plugin');
  });

  it('carries the subtitle files, chapters and credits a server lists beside the film', () => {
    const r = open({
      subtitles: [{ url: 'http://192.168.1.20:8420/s/1.srt', title: 'English\u202e', lang: 'en' }],
      chapters: [{ start: 600, title: 'Two' }, { start: 0, title: 'One' }, { start: 600, title: 'Again' }, { start: 1200 }],
      skip: { intro: { start: 30, end: 95 }, credits: { start: 3000, end: 2900 } },
    });
    expect(r.subtitles).toEqual([{ url: 'http://192.168.1.20:8420/s/1.srt', title: 'English', lang: 'en' }]);
    expect(r.chapters).toEqual([{ start: 0, title: 'One' }, { start: 600, title: 'Two' }, { start: 1200, title: '' }]);
    // A span that ends before it starts is no span.
    expect(r.skip).toEqual({ intro: { start: 30, end: 95 } });
  });

  it.each([
    ['a subtitle file on another server', { subtitles: [{ url: 'https://other.example.com/s.srt' }] }],
    ['a subtitle file without an address', { subtitles: [{ title: 'x' }] }],
    ['subtitles that are not a list', { subtitles: 'a.srt' }],
    ['thirty-three subtitle files', { subtitles: Array.from({ length: 33 }, () => ({ url: 'https://media.example.com/s.srt' })) }],
    ['a chapter without a start', { chapters: [{ title: 'x' }] }],
    ['five hundred and one chapters', { chapters: Array.from({ length: 501 }, (_, i) => ({ start: i })) }],
  ])('is refused with %s', (_, over) => {
    expect(() => open(over)).toThrow(/player\.open/);
  });

  it('gives mpv a pinned server over the loopback in plain http, the gate holding the server to its pin', () => {
    const pins = { 'https://nas.example.com:8920': ['ab'.repeat(32)], 'https://media.example.com:443': ['cd'.repeat(32)] };
    expect(mpvAddress('https://nas.example.com:8920/v.mkv?t=1', pins)).toBe('http://nas.example.com:8920/v.mkv?t=1');
    expect(mpvAddress('https://media.example.com/v.mkv', pins)).toBe('http://media.example.com:443/v.mkv');
    expect(mpvAddress('https://other.example.com/v.mkv', pins)).toBe('https://other.example.com/v.mkv');
    expect(mpvAddress('http://nas.example.com:8920/v.mkv', pins)).toBe('http://nas.example.com:8920/v.mkv');
    expect(mpvAddress('https://nas.example.com:8920/v.mkv', undefined)).toBe('https://nas.example.com:8920/v.mkv');
  });

  it.each([
    ['no key', { key: '' }],
    ['a key that is not text', { key: 7 }],
    ['a key of half a character', { key: 'a\uD800' }],
    ['a long key', { key: 'k'.repeat(201) }],
    ['a long source', { source: 's'.repeat(201) }],
    ['a group that is an object', { group: {} }],
    ['no address', { url: undefined }],
    ['another server', { url: 'https://other.example.com/a.mkv' }],
    ['http where https was granted', { url: 'http://media.example.com/a.mkv' }],
    ['a file', { url: 'file:///etc/hosts' }],
    ['an mpv protocol', { url: 'edl://!no_clip;/etc/hosts' }],
    ['a user in the address', { url: 'https://u:p@media.example.com/a.mkv' }],
    ['a header of the connection', { headers: { Host: 'x' } }],
    ['a header for a proxy', { headers: { 'Proxy-Authorization': 'x' } }],
    ['a header twice', { headers: { Accept: 'a', accept: 'b' } }],
    ['a header with a line end', { headers: { A: 'x\r\nB: y' } }],
    ['a header’s name with one', { headers: { 'A\r\nB': 'y' } }],
    ['a header that is a number', { headers: { A: 1 } }],
    ['seventeen headers', { headers: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`H${i}`, 'x'])) }],
  ])('is refused with %s', (_, over) => {
    expect(() => open(over)).toThrow(/player\.open/);
  });

  it('reads a place only when it is one', () => {
    for (const bad of [-1, NaN, Infinity, '5', null]) expect(open({ startAt: bad }).startAt, String(bad)).toBeNull();
    expect(open({ startAt: 0 }).startAt).toBe(0);
    expect(open({ resume: { position: 60 } }).resume).toEqual({ position: 60, updatedAt: null });
    expect(open({ resume: { position: 60, updatedAt: 5 } }).resume).toEqual({ position: 60, updatedAt: 5 });
    expect(open({ resume: { position: 60, updatedAt: '2030' } }).resume).toEqual({ position: 60, updatedAt: null });
    expect(open({ resume: { updatedAt: 5 } }).resume).toBeNull();
  });

  it('takes a track by its place or by words', () => {
    expect(open({ audio: { lang: 'de', title: 'Main' }, subtitle: { lang: 'en' } })).toMatchObject({ audio: { lang: 'de', title: 'Main' }, subtitle: { lang: 'en' } });
    for (const bad of [0, -1, 1.5, 'no', {}, true, 1000]) expect(open({ audio: bad, subtitle: bad }), String(bad)).toMatchObject({ audio: null, subtitle: null });
    // A film without sound is not something a plugin chooses.
    expect(open({ audio: false }).audio).toBeNull();
  });
});

describe('mpv’s options for it', () => {
  const PROXY = 'http://fp:t@127.0.0.1:4000';
  /** Through the host's gate, read by FFmpeg's demuxers alone, and only over the network. */
  const GATED = 'http-proxy=%26%http://fp:t@127.0.0.1:4000,demuxer=%4%lavf,demuxer-lavf-o=%63%protocol_whitelist=%40%http,https,httpproxy,tcp,tls,crypto,data,tls-verify=%3%yes,stream-lavf-o=%0%';

  it('carry every value as a value', () => {
    const title = 'x",script=/tmp/a.lua,%3%abc';
    const r = open({ title, audio: 2, subtitle: 3, headers: { 'X-Token': 'a,b\\c' } });
    expect(loadOptions(r, PROXY, null)).toBe(
      `force-media-title=%${title.length}%${title},ytdl=%2%no,${GATED},http-header-fields=%15%X-Token: a\\,b\\c,cookies=%2%no,aid=%1%2,sid=%1%3`,
    );
    expect(quoted('é')).toBe('%2%é');
  });

  it('say nothing about a track named by words, nor about where to start', () => {
    const options = loadOptions(open({ startAt: 60, audio: { lang: 'de' } }), PROXY, null);
    expect(options).toBe(`force-media-title=%6%A film,ytdl=%2%no,${GATED},http-header-fields-clr=%0%,cookies=%2%no`);
    expect(loadOptions(open({ subtitle: false }), PROXY, null)).toContain('sid=%2%no');
  });

  it('carry the cookies as the list the host made of them, apart from the headers', () => {
    expect(loadOptions(open({ headers: { A: '1', B: '2' } }), PROXY, 'hex://61')).toContain(',http-header-fields=%9%A: 1,B: 2,cookies=%3%yes,cookies-file=%8%hex://61');
    expect(headerList({ A: '1', B: '2' })).toBe('A: 1,B: 2');
  });

  // What mpv sends with every request from the viewer's mpv.conf: a file's own value replaces it.
  it('undo what the viewer’s own configuration would send, with or without a value of the plugin’s', () => {
    const bare = loadOptions(open(), PROXY, null);
    for (const own of [',http-header-fields-clr=%0%', 'stream-lavf-o=%0%', 'cookies=%2%no']) expect(bare).toContain(own);
    // The list written empty is a blank line in the request, and what follows it never reaches the gate.
    expect(bare).not.toContain('http-header-fields=');
    expect(loadOptions(open({ headers: { A: '1' } }), PROXY, null)).toContain('http-header-fields=%4%A: 1,cookies=%2%no');
  });

  it('are in mpv’s log in three spellings of a header, each to be blanked', () => {
    const value = 'k="a,b"';
    const option = headerList({ A: value });
    expect(loggedForms(value)).toEqual([value, 'k="a\\,b"', 'k=\\"a\\\\,b\\"']);
    expect(option).toContain(loggedForms(value)[1]);
  });
});

it('may be sent on to what the plugin names and was granted, not to the names under a wildcard', () => {
  expect(addressesOf({ hosts: ['a.example.org:8443', '*.example.net', 'http://localhost:8080'], origins: ['http://192.168.1.20:8420'] })).toEqual([
    'https://a.example.org:8443/', 'http://localhost:8080/', 'http://192.168.1.20:8420/',
  ]);
});

describe('a line of somebody else’s text', () => {
  it('is one line, without characters that reorder it, cut by whole characters', () => {
    expect(cleanLine('a\u202eb\r\n\tc', 10)).toBe('a b c');
    expect(cleanLine('😀😀😀', 2)).toBe('😀😀');
    expect(cleanLine('a\uD83D', 5)).toBe('a');
    expect(cleanLine('\u200f\u202eenO\u202c', 9)).toBe('enO');
    expect(cleanLine('\u200b\u2060\ufeff\u{e0041}', 9)).toBe('');
    expect(cleanLine('👩‍👧', 9)).toBe('👩‍👧');
    expect(cleanLine({}, 5)).toBe('');
  });
});
