import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import {
  claimSend,
  hashToken,
  invitationState,
  isOpen,
  newInvitation,
  pickOpenReservation,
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

  it('expires exactly seven days after it is issued', () => {
    const { invitation } = newInvitation('res-1001', NOW);
    expect(invitation.expiresAt.toMillis()).toBe(NOW + 7 * DAY_MS);
  });
});

describe('hashToken', () => {
  it('is SHA-256 in hex', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('isOpen', () => {
  const reservation = (arrivalDate: string, eligible = true): Reservation => ({
    name: 'Jordan Rivera',
    userId: 'user-1',
    email: 'guest1@example.test',
    arrivalDate,
    eligible,
  });

  it.each([
    ['arrives later', '2026-12-25'],
    ['arrives today (UTC)', '2026-12-18'],
  ])('is open when eligible and it %s', (_, arrivalDate) => {
    expect(isOpen(reservation(arrivalDate), NOW)).toBe(true);
  });

  it('stays open until the arrival day is over everywhere in the world', () => {
    const lastMoment = Date.parse('2026-12-19T11:59:59Z'); // still December 18 at UTC-12
    expect(isOpen(reservation('2026-12-18'), lastMoment)).toBe(true);
    expect(isOpen(reservation('2026-12-18'), lastMoment + 1000)).toBe(false);
  });

  it('is closed when the reservation is not eligible', () => {
    expect(isOpen(reservation('2026-12-25', false), NOW)).toBe(false);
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

describe('pickOpenReservation', () => {
  const open: Reservation = {
    name: 'Taylor Brooks',
    userId: 'user-test-1',
    email: 'reviewer@example.test',
    arrivalDate: '2027-06-01',
    eligible: true,
  };
  const candidates = [
    { id: 'test-1', reservation: open },
    { id: 'test-2', reservation: { ...open, eligible: false } },
    { id: 'test-3', reservation: undefined }, // listed but not in Firestore
    { id: 'test-4', reservation: { ...open, arrivalDate: '2026-12-17' } }, // arrival passed
    { id: 'test-5', reservation: open },
  ];

  it('picks only open candidates, at random', () => {
    expect(pickOpenReservation(candidates, NOW, () => 0)).toBe('test-1');
    expect(pickOpenReservation(candidates, NOW, () => 0.99)).toBe('test-5');
  });

  it('gives null when no candidate is open', () => {
    expect(pickOpenReservation(candidates.slice(1, 4), NOW, () => 0)).toBeNull();
    expect(pickOpenReservation([], NOW)).toBeNull();
  });
});

describe('invitationState', () => {
  const reservation: Reservation = {
    name: 'Jordan Rivera',
    userId: 'user-1',
    email: 'guest1@example.test',
    arrivalDate: '2026-12-25',
    eligible: true,
  };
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

  it.each(['used', 'replaced'] as const)('is %s when the link was %s', (status) => {
    expect(invitationState(invitation({ status }), reservation, NOW)).toBe(status);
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
    ['not eligible', { ...reservation, eligible: false }],
    ['past its arrival date', { ...reservation, arrivalDate: '2026-12-17' }],
    ['missing', undefined],
  ])('is closed when the reservation is %s', (_, closed) => {
    expect(invitationState(invitation(), closed, NOW)).toBe('closed');
  });

  it('reports a used link as used even after it expires', () => {
    const old = invitation({ status: 'used', expiresAt: Timestamp.fromMillis(NOW - DAY_MS) });
    expect(invitationState(old, reservation, NOW)).toBe('used');
  });
});

describe('claimSend', () => {
  const reservation: Reservation = {
    name: 'Jordan Rivera',
    userId: 'user-1',
    email: 'guest1@example.test',
    arrivalDate: '2026-12-25',
    eligible: true,
  };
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
