export interface Airline {
  readonly name: string;
  readonly iata: string;
  readonly aliases: readonly string[];
  /** Another code its flights use, such as after a merger. */
  readonly alsoUses?: string;
}

/** Suggested in the form. Guests can still enter any other airline. */
export const COMMON_AIRLINES: readonly Airline[] = [
  // Major U.S. Commercial Airlines
  { name: 'American Airlines', iata: 'AA', aliases: ['American', 'American Eagle'] },
  { name: 'Delta Air Lines', iata: 'DL', aliases: ['Delta', 'Delta Connection'] },
  { name: 'United Airlines', iata: 'UA', aliases: ['United', 'United Express'] },
  { name: 'Southwest Airlines', iata: 'WN', aliases: ['Southwest'] },
  { name: 'Alaska Airlines', iata: 'AS', aliases: ['Alaska'] },
  { name: 'JetBlue Airways', iata: 'B6', aliases: ['JetBlue'] },
  { name: 'Spirit Airlines', iata: 'NK', aliases: ['Spirit'] },
  { name: 'Frontier Airlines', iata: 'F9', aliases: ['Frontier'] },
  { name: 'Allegiant Air', iata: 'G4', aliases: ['Allegiant'] },
  { name: 'Hawaiian Airlines', iata: 'HA', aliases: ['Hawaiian'], alsoUses: 'AS' }, // merged with Alaska
  { name: 'Sun Country Airlines', iata: 'SY', aliases: ['Sun Country'] },
  { name: 'Breeze Airways', iata: 'MX', aliases: ['Breeze'] },
  { name: 'Avelo Airlines', iata: 'XP', aliases: ['Avelo'] },

  // Top International Carriers
  { name: 'Air Canada', iata: 'AC', aliases: [] },
  { name: 'WestJet', iata: 'WS', aliases: [] },
  { name: 'Aeromexico', iata: 'AM', aliases: [] },
  { name: 'Volaris', iata: 'Y4', aliases: [] },
  { name: 'Viva', iata: 'VB', aliases: ['Viva Aerobus'] },
  { name: 'British Airways', iata: 'BA', aliases: ['BA'] },
  { name: 'Virgin Atlantic', iata: 'VS', aliases: [] },
  { name: 'Lufthansa', iata: 'LH', aliases: [] },
  { name: 'Air France', iata: 'AF', aliases: [] },
  { name: 'KLM Royal Dutch Airlines', iata: 'KL', aliases: ['KLM'] },
  { name: 'Aer Lingus', iata: 'EI', aliases: [] },
  { name: 'Iberia', iata: 'IB', aliases: [] },
  { name: 'Turkish Airlines', iata: 'TK', aliases: [] },
  { name: 'Emirates', iata: 'EK', aliases: [] },
  { name: 'Qatar Airways', iata: 'QR', aliases: [] },
  { name: 'LATAM Airlines', iata: 'LA', aliases: ['LATAM'] },
  { name: 'Avianca', iata: 'AV', aliases: [] },
  { name: 'Copa Airlines', iata: 'CM', aliases: ['Copa'] },
  { name: 'All Nippon Airways', iata: 'NH', aliases: ['ANA'] },
  { name: 'Japan Airlines', iata: 'JL', aliases: ['JAL'] },
  { name: 'Korean Air', iata: 'KE', aliases: [] },
  { name: 'Qantas', iata: 'QF', aliases: [] },
];

/** Ignores case, accents and spaces, so "Delta Airlines" and "Aeroméxico" are recognized. */
const key = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();

/** The common airlines whose code, name or another of their names starts with the typed text. */
export function airlinesMatching(text: string): Airline[] {
  const typed = key(text);
  if (!typed) return [];
  return COMMON_AIRLINES.filter(
    ({ name, iata, aliases }) =>
      key(iata).startsWith(typed) ||
      [name, ...aliases].some((each) =>
        // From any word, so "Canada" finds Air Canada, except the "Air Lines" so many end with.
        each
          .split(' ')
          .some(
            (word, i, words) =>
              (i === 0 || !/^(air|lines)/i.test(word)) &&
              key(words.slice(i).join('')).startsWith(typed),
          ),
      ),
  );
}

/** The common airline with this name, or one of its other names. */
export const airlineNamed = (airline: string): Airline | undefined =>
  COMMON_AIRLINES.find(({ name, aliases }) =>
    [name, ...aliases].some((each) => key(each) === key(airline)),
  );

/** What to call an airline where space is short: Delta, KLM, or British Airways rather than BA. */
export const shortName = ({ name, iata, aliases }: Airline): string =>
  [name, ...aliases]
    .filter((each) => each !== iata)
    .reduce((shortest, each) => (each.length < shortest.length ? each : shortest));

/** The code a common airline's flight numbers usually start with, or '' for any other airline. */
export function codeOf(airline: string): string {
  return airlineNamed(airline)?.iata ?? '';
}

/** Whether a flight number is still empty, or only an airline code with no number yet. */
export function hasNoNumber(flightNumber: string): boolean {
  return /^([A-Z][A-Z\d]|\d[A-Z])?$/i.test(flightNumber.trim());
}

/**
 * Settles a flight number typed around the code the form filled in: adds the code to a bare number,
 * and drops it when the guest typed a whole flight number after it (DLDL1234, or DLAF123).
 */
export function settleCode(flightNumber: string, code: string): string {
  const typed = flightNumber.trim().toUpperCase();
  if (!code) return flightNumber;
  if (/^\d{1,4}[A-Z]?$/.test(typed)) return code + typed;
  if (!typed.startsWith(code)) return flightNumber;
  const rest = typed.slice(code.length).replace(/^[\s\p{Pd}]+/u, '');
  const isWhole =
    /^[A-Z]{2,3}[\s\p{Pd}]*\d/u.test(rest) ||
    COMMON_AIRLINES.some(({ iata }) => /\d/.test(iata) && rest.startsWith(iata));
  return isWhole ? rest : flightNumber;
}

/**
 * A heads-up when a common airline's flight number starts with another code, or '' when there is
 * nothing to say. It never stops the guest: a flight can be sold under a partner airline's code.
 */
export function codeMismatch(airline: string, flightNumber: string): string {
  const known = airlineNamed(airline);
  // IATA codes can include a digit, like B6 or F9.
  const code = /^[A-Z0-9]{2}(?=[\s\p{Pd}]*\d)/u.exec(flightNumber.trim().toUpperCase())?.[0];
  return known && code && code !== known.iata && code !== known.alsoUses
    ? `${shortName(known)} usually uses ${known.iata}—please double-check.`
    : '';
}
