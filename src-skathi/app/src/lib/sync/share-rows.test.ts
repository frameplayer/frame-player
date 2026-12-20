import { describe, expect, it } from 'vitest';

import { adviceOf, guestLine, needOf, senderLine, type ShareMember } from './share-rows';
import type { ShareState } from './share-words';

const NOW = 100_000;
const state = (over: Partial<ShareState> = {}): ShareState => ({ udp: 'stable', got: 0.4, down: 20, up: 0, link: 'linked', links: 1, fault: null, ...over });
const guest = (over: Partial<ShareState> = {}): ShareMember => ({ answer: 'joined', state: state(over), since: 0 });
const sender = (over: Partial<ShareState> = {}) => state({ got: 1, link: null, ...over });
const line = (m: ShareMember, s = sender(), others: ShareMember[] = []) => guestLine(m, s, 'Anna', others, 10, NOW);

describe('what a film needs', () => {
  it('is its size over its length', () => {
    expect(needOf({ size: 4_500_000_000, duration: 3600 })).toBe(10);
    expect(needOf({ size: 4_500_000_000, duration: 0 })).toBe(0);
  });
});

describe('a side is named only when the measurement tells the sides apart', () => {
  const alone = { link: 'no-path' as const, links: 0, got: 0 };

  it('nobody is named when two players simply do not connect', () => {
    expect(line(guest(alone)).key).toBe('share.row_no_path');
    expect(line(guest({ ...alone, udp: 'per-destination' }), sender({ udp: 'per-destination' })).key).toBe('share.row_no_path');
  });

  it('a network that lets nothing out is, on either side', () => {
    expect(line(guest({ ...alone, udp: 'blocked' })).key).toBe('share.row_blocked');
    expect(line(guest(alone), sender({ udp: 'blocked' })).key).toBe('share.row_sender_blocked');
    expect(senderLine(sender({ udp: 'blocked' }), [guest(alone)], 10, NOW).key).toBe('share.row_blocked');
  });

  it('a film that comes through the others is coming', () => {
    expect(line(guest({ link: 'no-path', links: 1 })).key).toBe('share.row_through');
  });

  it('one short guest among others who are not is short by themselves', () => {
    const short = guest({ down: 4 });
    expect(line(short).key).toBe('share.row_slow');
    expect(line(short, sender(), [guest()]).key).toBe('share.row_guest_slow');
    expect(senderLine(sender(), [short, guest()], 10, NOW).key).toBe('share.row_sending');
  });

  it('several, and every one of them short, is the sender’s upload', () => {
    const short = guest({ down: 4 });
    expect(senderLine(sender({ up: 8 }), [short, short], 10, NOW)).toMatchObject({ key: 'share.row_sender_slow', params: { have: '8.0', need: '20' } });
    expect(line(short, sender(), [short]).key).toBe('share.row_slow');
    // A connection just made has not shown its speed.
    const fresh = { ...short, since: NOW - 1000 };
    expect(senderLine(sender(), [fresh, fresh], 10, NOW).key).toBe('share.row_sending');
  });
});

describe('the steps', () => {
  it('go from the offer to the whole film', () => {
    expect(line({ answer: 'asked', state: null }).key).toBe('share.row_asked');
    expect(line({ answer: 'joined', state: null }).key).toBe('share.row_connecting');
    expect(line(guest({ got: 0 }), sender({ got: 0.3 })).key).toBe('share.row_waiting');
    expect(line(guest())).toMatchObject({ key: 'share.row_receiving', params: { pct: 40, speed: '20' } });
    expect(line(guest({ got: 1, links: 0, link: 'lost' })).key).toBe('share.row_got');
    expect(line(guest({ fault: 'no-space' }))).toMatchObject({ key: 'share.row_no_space', tone: 'bad' });
    expect(senderLine(sender({ got: 0.3 }), [], 10, NOW)).toMatchObject({ key: 'share.row_reading', params: { pct: 30 } });
    expect(senderLine(sender({ fault: 'file-gone' }), [], 10, NOW).key).toBe('share.row_file_gone');
  });

  it('advice goes to the viewer whose network it is about, while nothing reaches them', () => {
    expect(adviceOf(state({ udp: 'blocked', links: 0 }))).toBe('share.advice_blocked');
    expect(adviceOf(state({ udp: 'per-destination', links: 0, link: 'no-path' }))).toBe('share.advice_port');
    expect(adviceOf(state({ udp: 'per-destination' }))).toBeNull();
  });
});
