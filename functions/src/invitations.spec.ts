import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import {
  BLANK_FLIGHT,
  checkinDateFor,
  claimSend,
  hashToken,
  invitationState,
  isOpen,
  newInvitation,
  pickReservation,
  listSetting,
  MAX_ATTEMPTS,
  type Invitation,
  type Reservation,
} from './invitations';

const DAY_MS = 86_400_000;
const NOW = Date.parse('2026-12-18T12:00:00Z');

describe('newInvitation', () => {
  it('makes a 256-bit random token, URL-safe', () => {
    const { token } = newInvitation('res-1001', NOW);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes in base64url
  });

  it('makes a different token every time', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newInvitation('res-1001').token));
    expect(tokens.size).toBe(200);
  });

  it('uses the token hash as the document ID and stores no token', () => {
    const { token, id, invitation } = newInvitation('res-1001', NOW);
    expect(id).toBe(hashToken(token));
    expect(Object.keys(invitation).sort()).toEqual(['expiresAt', 'reservationId', 'status']);
    expect(JSON.stringify(invitation)).not.toContain(token);
    expect(invitation.reservationId).toBe('res-1001');
    expect(invitation.status).toBe('active');
  });

  it('expires eight days after it is issued, a day after check-in', () => {
    const { invitation } = newInvitation('res-1001', NOW);
    expect(invitation.expiresAt.toMillis()).toBe(NOW + 8 * DAY_MS);
  });
});

describe('hashToken', () => {
  it('is SHA-256 in hex', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

const reservation: Reservation = {
  customerId: 'C-1001',
  checkinDate: '2026-12-25',
  ...BLANK_FLIGHT,
};

describe('isOpen', () => {
  it.each([
    ['is later', '2026-12-25'],
    ['is today (UTC)', '2026-12-18'],
  ])('is open while the flight is blank and check-in %s', (_, checkinDate) => {
    expect(isOpen({ ...reservation, checkinDate }, NOW)).toBe(true);
  });

  it('stays open until check-in day is over everywhere in the world', () => {
    const lastMoment = Date.parse('2026-12-19T11:59:59Z'); // still December 18 at UTC-12
    const today = { ...reservation, checkinDate: '2026-12-18' };
    expect(isOpen(today, lastMoment)).toBe(true);
    expect(isOpen(today, lastMoment + 1000)).toBe(false);
  });

  it('is closed once there is a flight', () => {
    expect(isOpen({ ...reservation, flightNumber: 'DL1234' }, NOW)).toBe(false);
  });

  it('is closed when there is no reservation', () => {
    expect(isOpen(undefined, NOW)).toBe(false);
  });
});

describe('listSetting', () => {
  it('reads a comma-separated list, ignoring spaces and blanks', () => {
    expect(listSetting(' test-1, test-2,,test-3 ')).toEqual(['test-1', 'test-2', 'test-3']);
  });

  it('is empty when the setting is empty, which allows nothing', () => {
    expect(listSetting('')).toEqual([]);
    expect(listSetting(' , ')).toEqual([]);
  });
});

describe('checkinDateFor', () => {
  it('is a week away, going by the date in US Eastern time', () => {
    expect(checkinDateFor(NOW)).toBe('2026-12-25');
    expect(checkinDateFor(Date.parse('2026-12-19T04:59:00Z'))).toBe('2026-12-25'); // 11:59 PM
    expect(checkinDateFor(Date.parse('2026-12-19T05:00:00Z'))).toBe('2026-12-26');
  });

  it('keeps a new link working until check-in day is over in US Eastern time', () => {
    for (let hour = 0; hour < 24; hour++) {
      const now = Date.parse('2026-12-18T05:00:00Z') + hour * 3_600_000; // Midnight Eastern, on.
      const invited = { ...reservation, checkinDate: checkinDateFor(now) };
      const endOfDay = Date.parse('2026-12-26T04:59:00Z');
      expect(invitationState(newInvitation('res-1001', now).invitation, invited, endOfDay)).toBe(
        'ok',
      );
    }
  });
});

describe('pickReservation', () => {
  const pick = (ids: string[], invited: string[], random: number) =>
    pickReservation(ids, new Set(invited), () => random);

  it('picks at random', () => {
    expect(pick(['a', 'b', 'c'], [], 0)).toBe('a');
    expect(pick(['a', 'b', 'c'], [], 0.99)).toBe('c');
  });

  it('prefers a reservation without a link, until they all have one', () => {
    expect(pick(['a', 'b'], ['a'], 0)).toBe('b');
    expect(pick(['a', 'b'], ['a', 'b'], 0)).toBe('a');
  });

  it('gives null when there are none', () => {
    expect(pick([], [], 0)).toBeNull();
  });
});

describe('invitationState', () => {
  const invitation = (changes: Partial<Invitation> = {}): Invitation => ({
    reservationId: 'res-1001',
    status: 'active',
    expiresAt: Timestamp.fromMillis(NOW + DAY_MS),
    ...changes,
  });

  it('is ok for an active, unexpired link to an open reservation', () => {
    expect(invitationState(invitation(), reservation, NOW)).toBe('ok');
  });

  it('is invalid when there is no invitation', () => {
    expect(invitationState(undefined, undefined, NOW)).toBe('invalid');
  });

  it('is used when the link was used', () => {
    expect(invitationState(invitation({ status: 'used' }), reservation, NOW)).toBe('used');
  });

  it('is invalid for a status it does not know', () => {
    const odd = invitation({ status: 'paused' as Invitation['status'] });
    expect(invitationState(odd, reservation, NOW)).toBe('invalid');
  });

  it('is expired from the moment it expires', () => {
    const expired = invitation({ expiresAt: Timestamp.fromMillis(NOW) });
    expect(invitationState(expired, reservation, NOW)).toBe('expired');
  });

  it.each([
    ['past its check-in day', { ...reservation, checkinDate: '2026-12-16' }],
    ['missing', undefined],
  ])('is closed when the reservation is %s', (_, closed) => {
    expect(invitationState(invitation(), closed, NOW)).toBe('closed');
  });

  it('is used when the flight was sent with another link', () => {
    const sent = { ...reservation, flightNumber: 'DL1234' };
    expect(invitationState(invitation(), sent, NOW)).toBe('used');
  });

  it('reports a used link as used even after it expires', () => {
    const old = invitation({ status: 'used', expiresAt: Timestamp.fromMillis(NOW - DAY_MS) });
    expect(invitationState(old, reservation, NOW)).toBe('used');
  });
});

describe('claimSend', () => {
  const claim = (changes: Partial<Invitation> = {}) =>
    claimSend(
      {
        reservationId: 'res-1001',
        status: 'active',
        expiresAt: Timestamp.fromMillis(NOW + DAY_MS),
        ...changes,
      },
      reservation,
      NOW,
    );

  it('counts the try and blocks the link for a minute', () => {
    const sendingUntil = Timestamp.fromMillis(NOW + 60_000);
    expect(claim()).toEqual({ result: 'ok', changes: { attempts: 1, sendingUntil } });
    expect(claim({ attempts: 4, sendingUntil: null })).toEqual({
      result: 'ok',
      changes: { attempts: 5, sendingUntil },
    });
  });

  it('refuses a copy while sending, until the minute is up', () => {
    expect(claim({ sendingUntil: Timestamp.fromMillis(NOW + 1) })).toEqual({ result: 'sending' });
    expect(claim({ sendingUntil: Timestamp.fromMillis(NOW) }).result).toBe('ok');
  });

  it('allows the last try and refuses the next', () => {
    expect(claim({ attempts: MAX_ATTEMPTS - 1 }).result).toBe('ok');
    expect(claim({ attempts: MAX_ATTEMPTS })).toEqual({ result: 'limit' });
  });

  it('refuses a link that stopped working', () => {
    expect(claim({ status: 'used' })).toEqual({ result: 'used' });
    expect(claim({ expiresAt: Timestamp.fromMillis(NOW) })).toEqual({ result: 'expired' });
  });
});
