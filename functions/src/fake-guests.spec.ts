import { describe, expect, it } from 'vitest';
import { fakeGuests } from './fake-guests';
import { isOpen } from './invitations';

const NOW = Date.parse('2026-12-19T12:00:00Z');

describe('fakeGuests', () => {
  const { customers, reservations } = fakeGuests(NOW);

  it('gives 180 different customers', () => {
    expect(new Set(customers.map(({ id }) => id)).size).toBe(180);
    expect(new Set(customers.map(({ data }) => data.email)).size).toBe(180);
    expect(customers[0]).toEqual({
      id: 'C-1001',
      data: { name: 'Jordan Rivera', email: 'jordan.rivera@example.com' },
    });
  });

  it('gives 500 different reservations, all waiting for a flight', () => {
    expect(new Set(reservations.map(({ id }) => id)).size).toBe(500);
    expect(reservations.every(({ id }) => /^MR-\d{8}$/.test(id))).toBe(true);
    expect(reservations.every(({ data }) => isOpen(data, NOW))).toBe(true);
    expect(reservations[0]).toEqual({
      id: 'MR-48271306',
      data: {
        customerId: 'C-1001',
        checkinDate: '2027-01-18',
        airline: null,
        flightNumber: null,
        arrivalDate: null,
        arrivalTime: null,
        numOfGuests: null,
        comments: null,
        confirmationNumber: null,
      },
    });
  });

  it('gives every customer two or three reservations', () => {
    const owners = reservations.map(({ data }) => data.customerId);
    expect(new Set(owners)).toEqual(new Set(customers.map(({ id }) => id)));
    expect(owners.filter((id) => id === 'C-1001')).toHaveLength(3);
    expect(owners.filter((id) => id === 'C-1180')).toHaveLength(2);
  });

  it('keeps the first 200 reservations as they were, so loading more never changes them', () => {
    // Reservation 180 was C-1001's second when there were 200.
    expect(reservations[180].data.customerId).toBe('C-1001');
    expect(reservations[199]).toMatchObject({ id: 'MR-64659919', data: { customerId: 'C-1020' } });
  });
});
