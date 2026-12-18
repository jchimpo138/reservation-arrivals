// Used by both the Angular form and the submitFlight function, so the rules exist once.

/** The body the MRG flight-info API expects. */
export interface FlightInfoPayload {
  airline: string;
  arrivalDate: string; // YYYY-MM-DD
  arrivalTime: string; // HH:MM, 24-hour
  flightNumber: string;
  numOfGuests: number;
  comments?: string;
}

export type FlightErrors = Partial<Record<keyof FlightInfoPayload, string>>;

export const MAX_GUESTS = 20;
export const MAX_COMMENTS = 500;
const DAY_MS = 86_400_000;

/** A clean payload ready to send, or the problems found, by field. */
export function validateFlight(
  input: unknown,
  now = Date.now(),
): { flight: FlightInfoPayload } | { errors: FlightErrors } {
  const value = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const text = (key: string) => (typeof value[key] === 'string' ? value[key].trim() : '');
  const errors: FlightErrors = {};

  const airline = text('airline');
  if (airline.length < 2 || airline.length > 60) {
    errors.airline =
      airline.length > 60 ? 'Use 60 characters or fewer for the airline' : 'Enter the airline';
  }

  const flightNumber = text('flightNumber');
  // Airline code (2 characters with a letter, like DL or B6, or 3 letters), then 1-4 digits.
  if (!/^([A-Za-z]{2,3}|[A-Za-z]\d|\d[A-Za-z]) ?\d{1,4}[A-Za-z]?$/.test(flightNumber)) {
    errors.flightNumber = flightNumber
      ? 'Enter a flight number like BA117 or DL89'
      : 'Enter the flight number';
  }

  // Compared as UTC dates. A day of leeway in the past allows for time zones behind UTC.
  const arrivalDate = text('arrivalDate');
  const isRealDate =
    /^\d{4}-\d{2}-\d{2}$/.test(arrivalDate) &&
    !isNaN(Date.parse(arrivalDate)) &&
    new Date(arrivalDate).toISOString().startsWith(arrivalDate);
  const earliest = new Date(now - DAY_MS).toISOString().slice(0, 10);
  const latest = new Date(now + 365 * DAY_MS).toISOString().slice(0, 10);
  if (!isRealDate || arrivalDate < earliest || arrivalDate > latest) {
    errors.arrivalDate = !isRealDate
      ? 'Choose the arrival date'
      : arrivalDate < earliest
        ? 'Choose today or a later date'
        : 'Choose a date within the next year';
  }

  const arrivalTime = text('arrivalTime');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(arrivalTime)) {
    errors.arrivalTime = 'Enter the arrival time';
  }

  const numOfGuests = value['numOfGuests'];
  if (
    typeof numOfGuests !== 'number' ||
    !Number.isInteger(numOfGuests) ||
    numOfGuests < 1 ||
    numOfGuests > MAX_GUESTS
  ) {
    errors.numOfGuests =
      typeof numOfGuests === 'number'
        ? `Enter a whole number, 1 to ${MAX_GUESTS}`
        : 'Enter the number of guests';
  }

  const comments = text('comments');
  const commentsGiven = value['comments'] !== undefined && value['comments'] !== null;
  if (commentsGiven && (typeof value['comments'] !== 'string' || comments.length > MAX_COMMENTS)) {
    errors.comments = `Shorten your comments to ${MAX_COMMENTS} characters (it’s ${comments.length} now)`;
  }

  if (Object.keys(errors).length > 0) return { errors };
  return {
    flight: {
      airline,
      arrivalDate,
      arrivalTime,
      flightNumber,
      numOfGuests: numOfGuests as number,
      // Optional: sent only when the guest wrote something.
      ...(comments ? { comments } : {}),
    },
  };
}
