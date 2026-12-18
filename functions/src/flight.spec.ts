import { describe, expect, it } from 'vitest';
import { MAX_COMMENTS, validateFlight, type FlightErrors } from '../../shared/flight';

// A fixed "now": 2026-12-18 at noon UTC.
const NOW = Date.parse('2026-12-18T12:00:00Z');
const valid = {
  airline: 'Delta',
  flightNumber: 'DL 1234',
  arrivalDate: '2026-12-25',
  arrivalTime: '14:30',
  numOfGuests: 2,
};

/** The fields that have errors, sorted. */
function problems(input: unknown): (keyof FlightErrors)[] {
  const result = validateFlight(input, NOW);
  return 'errors' in result ? (Object.keys(result.errors).sort() as (keyof FlightErrors)[]) : [];
}
const withField = (field: string, value: unknown) => problems({ ...valid, [field]: value });

describe('validateFlight: required fields', () => {
  it('accepts valid details and returns the payload, trimmed', () => {
    expect(
      validateFlight({ ...valid, airline: '  Delta ', flightNumber: ' DL 1234 ' }, NOW),
    ).toEqual({
      flight: valid,
    });
  });

  it.each([undefined, null, 'text', 42])('flags every required field for %s', (input) => {
    expect(problems(input)).toEqual([
      'airline',
      'arrivalDate',
      'arrivalTime',
      'flightNumber',
      'numOfGuests',
    ]);
  });

  it.each(Object.keys(valid))('flags %s when it is missing', (field) => {
    const { [field as keyof typeof valid]: _, ...rest } = valid;
    expect(problems(rest)).toEqual([field]);
  });

  it('does not forward fields that are not part of the payload', () => {
    const result = validateFlight({ ...valid, reservationId: 'res-1001', email: 'a@b.c' }, NOW);
    expect(result).toEqual({ flight: valid });
  });
});

describe('validateFlight: individual rules', () => {
  it.each(['De', 'Delta Air Lines', 'x'.repeat(60)])('accepts airline %j', (airline) => {
    expect(withField('airline', airline)).toEqual([]);
  });
  it.each(['', '   ', 'D', 'x'.repeat(61), 5])('rejects airline %j', (airline) => {
    expect(withField('airline', airline)).toEqual(['airline']);
  });

  it.each(['DL 1234', 'DL1234', 'B6123', '9W 12', 'AAL 12', 'ba2490a', 'UA 1'])(
    'accepts flight number %j',
    (flightNumber) => expect(withField('flightNumber', flightNumber)).toEqual([]),
  );
  it.each(['1234', '1234A', 'DELTA 12', 'D 12', 'DL 12345', 'DL', 'DL-123', ''])(
    'rejects flight number %j',
    (flightNumber) => expect(withField('flightNumber', flightNumber)).toEqual(['flightNumber']),
  );

  it.each(['00:00', '09:05', '14:30', '23:59'])('accepts time %j', (arrivalTime) => {
    expect(withField('arrivalTime', arrivalTime)).toEqual([]);
  });
  it.each(['24:00', '12:60', '9:30', '2:30 PM', '14:30:00', 'banana', ''])(
    'rejects time %j',
    (arrivalTime) => expect(withField('arrivalTime', arrivalTime)).toEqual(['arrivalTime']),
  );

  it.each([1, 2, 20])('accepts %j guests', (numOfGuests) => {
    expect(withField('numOfGuests', numOfGuests)).toEqual([]);
  });
  it.each([0, -1, 21, 2.5, '2', null])('rejects %j guests', (numOfGuests) => {
    expect(withField('numOfGuests', numOfGuests)).toEqual(['numOfGuests']);
  });
});

describe('validateFlight: date boundaries', () => {
  it.each([
    ['today', '2026-12-18'],
    ['yesterday, allowed for time zones behind UTC', '2026-12-17'],
    ['365 days ahead', '2027-12-18'],
  ])('accepts %s', (_, arrivalDate) => {
    expect(withField('arrivalDate', arrivalDate)).toEqual([]);
  });

  it.each([
    ['two days ago', '2026-12-16'],
    ['366 days ahead', '2027-12-19'],
    ['a date that does not exist', '2026-02-30'],
    ['a date with a time', '2026-12-25T00:00'],
    ['US format', '12/25/2026'],
    ['empty', ''],
  ])('rejects %s', (_, arrivalDate) => {
    expect(withField('arrivalDate', arrivalDate)).toEqual(['arrivalDate']);
  });
});

describe('validateFlight: optional comments', () => {
  const flightWith = (comments: unknown) => {
    const result = validateFlight({ ...valid, comments }, NOW);
    return 'flight' in result ? result.flight : undefined;
  };

  it('forwards comments, trimmed', () => {
    expect(flightWith('  Car seat please ')).toEqual({ ...valid, comments: 'Car seat please' });
  });
  it.each([undefined, null, '', '   '])('leaves the comments key out for %j', (comments) => {
    expect(flightWith(comments)).toEqual(valid);
    expect(flightWith(comments)).not.toHaveProperty('comments');
  });
  it(`accepts ${MAX_COMMENTS} characters and rejects more`, () => {
    expect(withField('comments', 'x'.repeat(MAX_COMMENTS))).toEqual([]);
    expect(withField('comments', 'x'.repeat(MAX_COMMENTS + 1))).toEqual(['comments']);
  });
  it('rejects comments that are not text', () => {
    expect(withField('comments', 5)).toEqual(['comments']);
  });
});
