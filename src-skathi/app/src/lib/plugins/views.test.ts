import { describe, expect, it } from 'vitest';

import type { Access } from './origin';
import { cleanResult, cleanView, initialValues } from './views';

const access: Access = { hosts: ['img.example.com'], origins: ['http://192.168.1.20:8096'] };
const clean = (raw: unknown) => cleanView(access, raw);

describe('a view from a plugin', () => {
  it('is copied field by field: nothing of the plugin’s own object is drawn', () => {
    const raw = {
      kind: 'shelves',
      title: 'Home',
      onclick: 'alert(1)',
      shelves: [
        {
          title: 'Continue watching',
          shape: 'wide',
          more: 'resume',
          __proto__: { evil: true },
          items: [{ title: 'A film', subtitle: '2021', image: 'https://img.example.com/a.jpg', progress: 0.4, badge: '3', watched: true, route: 'item/1', html: '<b>x</b>' }],
        },
      ],
    };
    expect(clean(raw)).toEqual({
      kind: 'shelves',
      title: 'Home',
      shelves: [
        {
          title: 'Continue watching',
          shape: 'wide',
          more: 'resume',
          limit: null,
          items: [{ title: 'A film', subtitle: '2021', image: 'https://img.example.com/a.jpg', progress: 0.4, badge: '3', watched: true, route: 'item/1' }],
        },
      ],
    });
  });

  it('reads a list: entries with their lines and named facts, each cut to a count', () => {
    const raw = {
      kind: 'list',
      title: 'To watch',
      numbered: true,
      more: 'list/100',
      items: [
        {
          title: 'A film',
          subtitle: 'Un film, 1999',
          lines: ['drama, 1 h 52 min', 'France', 3, '', 'a fifth line', 'a sixth'],
          facts: [
            { label: 'IMDb', value: '8.0', tone: 'good' },
            { label: 'Critics', value: '61%', tone: 'loud' },
            { label: 'Friends' },
            { value: '7.0' },
            'not a fact',
          ],
          image: 'https://img.example.com/a.jpg',
          badge: '18+',
          corner: { text: ' 7.7 ', tone: 'good', color: 'red' },
          action: { id: 'look', data: { id: 1 } },
          style: 'color: red',
        },
        { subtitle: 'no title, no entry' },
      ],
    };
    expect(clean(raw)).toEqual({
      kind: 'list',
      title: 'To watch',
      numbered: true,
      more: 'list/100',
      items: [
        {
          title: 'A film',
          subtitle: 'Un film, 1999',
          lines: ['drama, 1 h 52 min', 'France', '3', 'a fifth line'],
          facts: [
            { label: 'IMDb', value: '8.0', tone: 'good' },
            { label: 'Critics', value: '61%', tone: null },
          ],
          image: 'https://img.example.com/a.jpg',
          progress: null,
          badge: '18+',
          corner: { text: '7.7', tone: 'good' },
          watched: false,
          action: { id: 'look', data: { id: 1 } },
        },
      ],
    });
    expect(clean({ kind: 'list' })).toEqual({ kind: 'list', title: '', numbered: false, items: [], more: null });
    // A corner is a few characters with a tone, or nothing at all.
    const card = (c: unknown) => (clean({ kind: 'grid', items: [{ title: 'A', corner: c }] }) as unknown as { items: Record<string, unknown>[] }).items[0];
    expect(card({ text: '8.1', tone: 'loud' }).corner).toEqual({ text: '8.1', tone: null });
    expect(card({ text: 'a very long text' }).corner).toEqual({ text: 'a very l', tone: null });
    for (const none of [{ text: ' ' }, '8.1', null, { tone: 'good' }]) expect('corner' in card(none)).toBe(false);
  });

  it('draws a picture only from an address the plugin may reach', () => {
    const card = (image: unknown) => {
      const view = clean({ kind: 'grid', items: [{ title: 'x', image }] });
      return view?.kind === 'grid' ? view.items[0].image : 'no view';
    };
    expect(card('https://img.example.com/a.jpg')).toBe('https://img.example.com/a.jpg');
    expect(card('http://192.168.1.20:8096/Items/1/Images/Primary')).toBe('http://192.168.1.20:8096/Items/1/Images/Primary');
    for (const refused of ['https://tracker.example.net/pixel.gif?who=me', 'http://img.example.com/a.jpg', 'file:///etc/hosts', 'data:image/png;base64,AAAA', 'javascript:alert(1)', 7, null, `https://img.example.com/${'a'.repeat(3000)}`]) {
      expect(card(refused), String(refused).slice(0, 40)).toBeNull();
    }
  });

  it('is cut to a length and a count', () => {
    const view = clean({
      kind: 'grid',
      title: 'x'.repeat(1000),
      items: Array.from({ length: 1000 }, (_, i) => ({ title: `Card ${i}`, badge: 'a very long badge', progress: 7 })),
    });
    if (view?.kind !== 'grid') throw new Error('not a grid');
    expect(view.title.length).toBe(200);
    expect(view.items.length).toBe(200);
    expect(view.items[0].badge.length).toBe(12);
    expect(view.items[0].progress).toBe(1);
  });

  it('takes control characters out of a line and keeps a line break only where text is a paragraph', () => {
    const view = clean({ kind: 'detail', title: 'A\u0000B\nC', overview: 'one\ntwo\u0007' });
    if (view?.kind !== 'detail') throw new Error('not a detail');
    expect(view.title).toBe('A B C');
    expect(view.overview).toBe('one\ntwo');
  });

  it('drops what is not a card, a button or a field, and keeps the rest', () => {
    const view = clean({
      kind: 'form',
      fields: [
        { id: 'server', type: 'address', label: 'Server', value: 'http://192.168.1.20:8096' },
        { id: 'password', type: 'password', label: 'Password' },
        { id: 'remember', type: 'switch', label: 'Remember', value: true },
        { id: 'quality', type: 'select', label: 'Quality', value: 'x', options: [{ value: 'a', label: 'Auto' }, { nope: 1 }] },
        { id: 'empty', type: 'select', label: 'No options' },
        { id: 'x', type: 'iframe', label: 'Frame' },
        { type: 'text', label: 'No id' },
        'text',
      ],
      buttons: [{ label: 'Sign in', action: { id: 'login', data: { a: 1 } }, style: 'primary' }, { label: 'No action' }, { action: { id: 'x' } }, { label: 'Odd', action: { id: 'odd' }, style: 'huge' }],
      error: 'Wrong password',
    });
    if (view?.kind !== 'form') throw new Error('not a form');
    expect(view.fields.map((f) => [f.id, f.type, f.value])).toEqual([
      ['server', 'address', 'http://192.168.1.20:8096'],
      ['password', 'password', ''],
      ['remember', 'switch', 'true'],
      ['quality', 'select', 'x'],
    ]);
    expect(view.fields[3].options).toEqual([{ value: 'a', label: 'Auto' }]);
    expect(view.buttons).toEqual([
      { label: 'Sign in', action: { id: 'login', data: { a: 1 } }, style: 'primary' },
      { label: 'Odd', action: { id: 'odd', data: null }, style: 'plain' },
    ]);
    expect(initialValues(view)).toEqual({ server: 'http://192.168.1.20:8096', password: '', remember: 'true', quality: 'x' });
  });

  it('reads a title’s page: buttons, pickers, seasons, episodes', () => {
    const view = clean({
      kind: 'detail',
      title: 'A series',
      subtitle: '2019',
      meta: ['Drama', '45 min', 7, { no: 1 }],
      overview: 'About it.',
      poster: 'https://img.example.com/p.jpg',
      backdrop: 'https://elsewhere.example.net/b.jpg',
      progress: 0.5,
      buttons: [{ label: 'Resume', action: { id: 'play', data: 'ep1' }, style: 'primary' }],
      pickers: [{ id: 'audio', label: 'Audio', value: 'missing', options: [{ value: '1', label: 'English' }, { value: '2', label: 'Russian' }] }],
      tabs: [{ label: 'Season 1', route: 'series/1/s1', selected: true }, { label: 'No route' }],
      rowsTitle: 'Episodes',
      rows: [{ title: '1. Pilot', subtitle: '45 min', text: 'It begins.', image: 'https://img.example.com/e1.jpg', progress: 1, watched: true, action: { id: 'play', data: 'ep1' } }, { subtitle: 'no title' }],
    });
    if (view?.kind !== 'detail') throw new Error('not a detail');
    expect(view.meta).toEqual(['Drama', '45 min', '7']);
    expect(view.backdrop).toBeNull();
    expect(view.pickers[0].value).toBe('1');
    expect(view.tabs).toEqual([{ label: 'Season 1', route: 'series/1/s1', selected: true }]);
    expect(view.rows).toEqual([{ title: '1. Pilot', subtitle: '45 min', text: 'It begins.', image: 'https://img.example.com/e1.jpg', progress: 1, watched: true, action: { id: 'play', data: 'ep1' } }]);
    expect(initialValues(view)).toEqual({ audio: '1' });
  });

  it('lets a shelf say how many cards it shows, as a whole number in reason', () => {
    const limitOf = (limit: unknown) => {
      const view = clean({ kind: 'shelves', shelves: [{ title: 'Latest', items: [{ title: 'x' }], limit }] });
      return view?.kind === 'shelves' ? view.shelves[0].limit : 'no view';
    };
    expect(limitOf(10)).toBe(10);
    expect(limitOf(undefined)).toBeNull();
    for (const bad of [0, -3, 2.5, '10', Number.NaN]) expect(limitOf(bad), String(bad)).toBeNull();
    expect(limitOf(100000)).toBe(200);
  });

  it('says a kind it does not know rather than drawing it wrong, and is nothing for what is no view', () => {
    expect(clean({ kind: 'carousel', items: [] })).toEqual({ kind: 'unsupported', was: 'carousel' });
    for (const bad of [null, 'text', 7, [], {}, { kind: 5 }]) expect(clean(bad)).toBeNull();
  });

  it('gives a press one meaning: a route before an action, neither for a bad one', () => {
    const view = clean({
      kind: 'grid',
      items: [
        { title: 'both', route: 'a', action: { id: 'x' } },
        { title: 'action', action: { id: 'x', data: 'y'.repeat(5000) } },
        { title: 'neither', route: '', action: 'play' },
        { title: 'long', route: 'r'.repeat(600) },
      ],
    });
    if (view?.kind !== 'grid') throw new Error('not a grid');
    expect(view.items.map((c) => [c.route, c.action])).toEqual([
      ['a', undefined],
      [undefined, { id: 'x', data: null }],
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });
});

describe('a plugin’s answer to an action', () => {
  it('is where to go or what to show, and nothing else', () => {
    expect(cleanResult(access, null)).toEqual({ navigate: null, replace: null, back: false, refresh: false, view: null, toast: '' });
    expect(cleanResult(access, { navigate: 'item/1', back: 'yes', refresh: true, toast: 'Saved', run: 'rm -rf' })).toEqual({ navigate: 'item/1', replace: null, back: false, refresh: true, view: null, toast: 'Saved' });
    expect(cleanResult(access, { view: { kind: 'message', title: 'Signed out' } }).view).toEqual({ kind: 'message', title: 'Signed out', text: '', buttons: [] });
  });
});
