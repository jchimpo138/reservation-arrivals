// Used by both the Angular form and the submitFlight function, so the rules exist once. The
// challenge endpoint only checks that the required fields aren't empty, so these rules are the real
// protection.

/** The body the challenge endpoint expects. */
export interface FlightInfoPayload {
  airline: string;
  arrivalDate: string; // YYYY-MM-DD
  arrivalTime: string; // HH:MM, 24-hour
  flightNumber: string;
  numOfGuests: number;
  comments?: string;
}

export type FlightField = keyof FlightInfoPayload;
export type FlightErrors = Partial<Record<FlightField, string>>;

export const MAX_GUESTS = 99;
const MAX_COMMENTS = 500;
const MAX_DAYS_AHEAD = 30;
const HOUR_MS = 3_600_000;

/** The UTC date at a moment, as YYYY-MM-DD. */
const toDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/**
 * The first and last arrival dates allowed: from any day that is still today somewhere in the
 * world, to 30 days ahead.
 */
export function arrivalDates(now = Date.now()): { min: string; max: string } {
  return {
    min: toDay(now - 12 * HOUR_MS),
    max: toDay(now + (14 + MAX_DAYS_AHEAD * 24) * HOUR_MS),
  };
}

/** Removes stray spaces and dashes, and settles on one way to write a flight number, such as DL1234. */
function tidy(field: FlightField, value: unknown): unknown {
  if (typeof value !== 'string') return value ?? '';
  if (field === 'flightNumber') {
    // Only a space or dash after a full airline code, so "D 12" can't pass as airline D1. \p{Pd} is
    // any dash, since phones can turn a hyphen into a longer one.
    return value
      .trim()
      .toUpperCase()
      .replace(/^([A-Z\d]{2,3})[\s\p{Pd}]+(?=\d)/u, '$1');
  }
  return field === 'airline' ? value.trim().replace(/\s+/g, ' ') : value.trim();
}

/** Says what is wrong with one field's value, or returns null when it is fine. */
export function flightProblem(field: FlightField, input: unknown, now = Date.now()): string | null {
  const value = tidy(field, input);
  if (field === 'numOfGuests') {
    if (typeof value !== 'number') return 'Enter the number of guests';
    return Number.isInteger(value) && value >= 1 && value <= MAX_GUESTS
      ? null
      : `Enter a whole number, 1 to ${MAX_GUESTS}`;
  }
  const isText = typeof value === 'string';
  switch (field) {
    case 'airline':
      if (!isText || value.length < 2 || !/\p{L}/u.test(value)) return 'Enter the airline';
      if (value.length > 60) return 'Use 60 characters or fewer';
      // Control characters, invisible ones such as a zero-width space, and half an emoji (\p{Cs}),
      // which Firestore can't save.
      return /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value) ? 'Use only letters, numbers and symbols' : null;
    case 'flightNumber':
      if (!isText || !value) return 'Enter the flight number';
      // Airline code (2 characters, like DL, B6 or 9W, or 3 letters), then 1-4 digits, not all 0. A
      // 2-character code needs a letter, or a plain "1234" would pass as airline 12, flight 34.
      return /^([A-Z]{2,3}|[A-Z]\d|\d[A-Z])(?!0+[A-Z]?$)\d{1,4}[A-Z]?$/.test(value)
        ? null
        : 'Enter a flight number like DL2549';
    case 'arrivalDate': {
      if (!isText || !isRealDay(value)) return 'Enter a valid date'; // Browsers give a blank for April 31 too.
      const { min, max } = arrivalDates(now);
      if (value < min) return 'Pick a later date';
      return value > max ? `Latest is ${monthAndDay(max)}` : null;
    }
    case 'arrivalTime':
      return isText && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? null : 'Enter the time';
    case 'comments':
      if (!isText) return 'Enter comments as text';
      if (value.length > MAX_COMMENTS) {
        return `Shorten your comments to ${MAX_COMMENTS} characters (it’s ${value.length} now)`;
      }
      // Any control character except a tab or a new line, or half an emoji.
      return /[^\P{Cc}\t\n\r]|\p{Cs}/u.test(value) ? 'Use only letters, numbers and symbols' : null;
  }
}

const FIELDS: FlightField[] = [
  'airline',
  'flightNumber',
  'arrivalDate',
  'arrivalTime',
  'numOfGuests',
  'comments',
];

/**
 * A clean payload ready to send, or the problems found, by field. Input with a property that isn't
 * a flight field is refused too; there's no field to blame, so `errors` can be empty.
 */
export function validateFlight(
  input: unknown,
  now = Date.now(),
): { flight: FlightInfoPayload } | { errors: FlightErrors } {
  const values: Partial<Record<string, unknown>> =
    typeof input === 'object' && input !== null ? { ...input } : {};
  const errors: FlightErrors = {};
  for (const field of FIELDS) {
    const problem = flightProblem(field, values[field], now);
    if (problem) errors[field] = problem;
  }
  const onlyFlightFields = Object.keys(values).every((key) => FIELDS.includes(key as FlightField));
  if (Object.keys(errors).length > 0 || !onlyFlightFields) return { errors };

  const { comments, ...flight } = Object.fromEntries(
    FIELDS.map((field) => [field, tidy(field, values[field])]),
  ) as unknown as FlightInfoPayload;
  // Optional: sent only when the guest wrote something.
  return { flight: { ...flight, ...(comments && { comments }) } };
}

/** A day the way people write it, such as Jan 2. */
function monthAndDay(day: string): string {
  const options = { month: 'short', day: 'numeric', timeZone: 'UTC' } as const;
  return new Date(day).toLocaleDateString('en-US', options);
}

/** Rejects dates that don't exist, such as February 30. */
function isRealDay(value: string): boolean {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  return !Number.isNaN(time) && toDay(time) === value;
}
