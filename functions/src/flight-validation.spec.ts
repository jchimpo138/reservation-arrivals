import { describe, expect, it } from 'vitest';
import { arrivalDates, validateFlight, type FlightErrors } from '../../shared/flight-validation';

// A fixed "now": 2026-12-18 at noon UTC.
const NOW = Date.parse('2026-12-18T12:00:00Z');
const valid = {
  airline: 'Delta',
  flightNumber: 'DL1234',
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
  it('accepts valid details and returns the payload, tidied', () => {
    const typed = { ...valid, airline: '  Delta   Air Lines ', flightNumber: ' dl 1234 ' };
    expect(validateFlight(typed, NOW)).toEqual({
      flight: { ...valid, airline: 'Delta Air Lines' },
    });
  });

  it.each(['DL-1234', 'dl–1234', 'DL - 1234'])('tidies flight number %j', (flightNumber) => {
    expect(validateFlight({ ...valid, flightNumber }, NOW)).toEqual({ flight: valid });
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

  it('refuses properties that are not part of the payload', () => {
    expect(validateFlight({ ...valid, reservationId: 'res-1001' }, NOW)).toEqual({ errors: {} });
  });
});

describe('validateFlight: individual rules', () => {
  it.each(['De', '9 Air', 'Aeroméxico', '日本航空', "L'Avion", 'x'.repeat(60)])(
    'accepts airline %j',
    (airline) => {
      expect(withField('airline', airline)).toEqual([]);
    },
  );
  it.each([
    '',
    '   ',
    'D',
    'x'.repeat(61),
    5,
    {},
    'De\u0000lta',
    'Delta\u0007',
    '\u200b\u200b',
    'Delta\u202e',
    'Delta\ud800',
    'Delta\udfff',
    '--',
    '12',
  ])('rejects airline %j', (airline) => {
    expect(withField('airline', airline)).toEqual(['airline']);
  });

  it.each([
    'DL 1234',
    'DL1234',
    'B6123',
    'F9 12',
    'G4 1',
    'Y4 123',
    '9W 12',
    'AAL 12',
    'ba2490a',
    'UA 1',
    'DL 0001',
    'B6 10',
  ])('accepts flight number %j', (flightNumber) =>
    expect(withField('flightNumber', flightNumber)).toEqual([]),
  );
  it.each([
    '1234',
    '1234A',
    'DELTA 12',
    'D 12',
    'DL 12345',
    'DL',
    'D-12',
    'DL-12-3',
    'DL-',
    'DL0000',
    'B6 0',
    'DL0A',
    '',
  ])('rejects flight number %j', (flightNumber) =>
    expect(withField('flightNumber', flightNumber)).toEqual(['flightNumber']),
  );

  it.each(['00:00', '09:05', '14:30', '23:59'])('accepts time %j', (arrivalTime) => {
    expect(withField('arrivalTime', arrivalTime)).toEqual([]);
  });
  it.each(['24:00', '12:60', '9:30', '2:30 PM', '14:30:00', 'banana', ''])(
    'rejects time %j',
    (arrivalTime) => expect(withField('arrivalTime', arrivalTime)).toEqual(['arrivalTime']),
  );

  it.each([1, 2, 99])('accepts %j guests', (numOfGuests) => {
    expect(withField('numOfGuests', numOfGuests)).toEqual([]);
  });
  it.each([0, -1, 100, 2.5, '2', null])('rejects %j guests', (numOfGuests) => {
    expect(withField('numOfGuests', numOfGuests)).toEqual(['numOfGuests']);
  });
});

describe('validateFlight: date boundaries', () => {
  it.each([
    ['today', '2026-12-18'],
    ['30 days from today, which is already December 19 in the east', '2027-01-18'],
  ])('accepts %s', (_, arrivalDate) => {
    expect(withField('arrivalDate', arrivalDate)).toEqual([]);
  });

  it.each([
    ['yesterday', '2026-12-17'],
    ['more than 30 days ahead', '2027-01-19'],
    ['the right day in the wrong year', '2027-12-25'],
    ['a date that does not exist', '2026-02-30'],
    ['a date with a time', '2026-12-25T00:00'],
    ['US format', '12/25/2026'],
    ['empty', ''],
  ])('rejects %s', (_, arrivalDate) => {
    expect(withField('arrivalDate', arrivalDate)).toEqual(['arrivalDate']);
  });
});

describe('arrivalDates', () => {
  it('allows a day until it is over everywhere in the world', () => {
    expect(arrivalDates(Date.parse('2026-12-18T11:59:59Z')).min).toBe('2026-12-17');
    expect(arrivalDates(Date.parse('2026-12-18T12:00:00Z')).min).toBe('2026-12-18');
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
  it('accepts 500 characters and rejects more', () => {
    expect(withField('comments', 'x'.repeat(500))).toEqual([]);
    expect(withField('comments', 'x'.repeat(501))).toEqual(['comments']);
  });
  it('keeps new lines and tabs, and rejects other control characters', () => {
    expect(withField('comments', 'Car seat\n\tand golf bags')).toEqual([]);
    expect(withField('comments', 'Car\u0000seat')).toEqual(['comments']);
  });
  it('accepts an emoji, and rejects half of one, which Firestore cannot save', () => {
    expect(withField('comments', '😀 see you soon')).toEqual([]);
    expect(withField('comments', '\ud800')).toEqual(['comments']);
    expect(withField('comments', '\udfff')).toEqual(['comments']);
  });
  it.each([5, {}, ['text']])('rejects %j, with a message that fits', (comments) => {
    expect(validateFlight({ ...valid, comments }, NOW)).toEqual({
      errors: { comments: 'Enter comments as text' },
    });
  });
});
