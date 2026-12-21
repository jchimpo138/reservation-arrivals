// The demo user database: made-up guests standing in for Monster Reservations' CRM, which would
// already know them. Their flight details are blank until a guest fills in the form.
import { BLANK_FLIGHT, type Customer, type Reservation } from './invitations';

const FIRST_NAMES =
  'Jordan Taylor Casey Morgan Riley Avery Quinn Parker Reese Rowan Sam Alex Jamie Drew Cameron Dana Robin Skyler Hayden Emerson Finley Harper Kendall Logan Peyton'.split(
    ' ',
  );
const LAST_NAMES =
  'Rivera Brooks Nguyen Patel Morales Bennett Coleman Foster Griffin Hayes Jensen Keller Lawson Mercer Novak Ortiz Porter Ramsey Sutton Walsh'.split(
    ' ',
  );
// Never change CUSTOMERS: reservation i belongs to customer i % CUSTOMERS, so a new value would
// give reservations already in a database new owners here but not there.
const CUSTOMERS = 180;
// As many as generateMagicLink's 500 invitations, so every link gets its own reservation. The
// first 140 customers have three, the rest two.
const RESERVATIONS = 500;
const DAY_MS = 86_400_000;

/** The same customers and reservations every time for the same day. */
export function fakeGuests(now = Date.now()) {
  const customers = Array.from({ length: CUSTOMERS }, (_, i) => {
    const first = FIRST_NAMES[i % FIRST_NAMES.length];
    const round = Math.floor(i / FIRST_NAMES.length);
    const last = LAST_NAMES[((i % FIRST_NAMES.length) * 7 + round) % LAST_NAMES.length];
    const data: Customer = {
      name: `${first} ${last}`,
      email: `${first}.${last}@example.com`.toLowerCase(),
    };
    return { id: `C-${1001 + i}`, data };
  });
  const reservations = Array.from({ length: RESERVATIONS }, (_, i) => {
    const data: Reservation = {
      customerId: customers[i % CUSTOMERS].id,
      // Between 1 and 11 months away. Creating a link moves it to a week away.
      checkinDate: new Date(now + (30 + ((i * 37) % 300)) * DAY_MS).toISOString().slice(0, 10),
      ...BLANK_FLIGHT,
    };
    // Looks random, but never repeats.
    return { id: `MR-${40_000_000 + ((8_271_306 + i * 7_368_787) % 50_000_000)}`, data };
  });
  return { customers, reservations };
}
