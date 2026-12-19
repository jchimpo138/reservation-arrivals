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

/**
 * A heads-up when a common airline's flight number starts with another code, or '' when there is
 * nothing to say. It never stops the guest: a flight can be sold under a partner airline's code.
 */
export function codeMismatch(airline: string, flightNumber: string): string {
  const known = COMMON_AIRLINES.find(({ name, aliases }) =>
    [name, ...aliases].some((each) => key(each) === key(airline)),
  );
  // IATA codes can include a digit, like B6 or F9.
  const code = /^[A-Z0-9]{2}(?=\s*\d)/.exec(flightNumber.trim().toUpperCase())?.[0];
  return known && code && code !== known.iata && code !== known.alsoUses
    ? `${known.name} flight numbers usually start with ${known.iata}. Is this one right?`
    : '';
}
