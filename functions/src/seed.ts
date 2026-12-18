// Development only. Fills the Firestore emulator with simulated MRG reservations and prints an
// invitation link for each, adds the test reservations the tester page picks from
// (TEST_RESERVATIONS), and creates the tester account in the Auth emulator (TESTER_UIDS).
// Run with the emulators started: npm --prefix functions run seed
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { newInvitation, type Reservation } from './invitations';

const APP_URL = 'http://localhost:4300';
const DAY_MS = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);

// Each reservation gets one invitation, issued this many days ago (8 days ago = already expired).
const reservations: { id: string; note: string; issuedDaysAgo: number; data: Reservation }[] = [
  {
    id: 'res-1001',
    note: 'ready to use',
    issuedDaysAgo: 0,
    data: {
      name: 'Jordan Rivera',
      userId: 'user-1',
      email: 'guest1@example.test',
      arrivalDate: inDays(5),
      eligible: true,
    },
  },
  {
    id: 'res-1002',
    note: 'expired',
    issuedDaysAgo: 8,
    data: {
      name: 'Sam Patel',
      userId: 'user-2',
      email: 'guest2@example.test',
      arrivalDate: inDays(4),
      eligible: true,
    },
  },
  {
    id: 'res-1003',
    note: 'reservation not eligible',
    issuedDaysAgo: 0,
    data: {
      name: 'Alex Morgan',
      userId: 'user-3',
      email: 'guest3@example.test',
      arrivalDate: inDays(6),
      eligible: false,
    },
  },
];

// Listed in TEST_RESERVATIONS. No invitation: the tester page creates them.
const testReservations: { id: string; data: Reservation }[] = [
  ['test-1', 'Taylor Brooks'],
  ['test-2', 'Casey Nguyen'],
].map(([id, name]) => ({
  id,
  data: {
    name,
    userId: `user-${id}`,
    email: 'reviewer@example.test',
    arrivalDate: inDays(300),
    eligible: true,
  },
}));

// Emulator-only sign-in for the tester page. Its user ID is listed in TESTER_UIDS.
// The production tester account is created separately and never appears in this repository.
const TESTER = {
  uid: 'tester-1',
  email: 'tester@example.test',
  password: 'emulator-only-password',
};

async function seed() {
  // Always the emulators, never a real project.
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8280';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9399';
  initializeApp({ projectId: 'demo-reservation-arrivals' });
  const db = getFirestore();

  await db.recursiveDelete(db.collection('reservations'));
  await db.recursiveDelete(db.collection('invitations'));

  for (const { id, note, issuedDaysAgo, data } of reservations) {
    const { token, id: hash, invitation } = newInvitation(id, Date.now() - issuedDaysAgo * DAY_MS);
    await db.collection('reservations').doc(id).set(data);
    await db.collection('invitations').doc(hash).set(invitation);
    console.log(`${id}  ${note}\n  ${APP_URL}/invite#${token}`);
  }
  for (const { id, data } of testReservations) {
    await db.collection('reservations').doc(id).set(data);
  }
  console.log(`test reservations: ${testReservations.map((r) => r.id).join(', ')}`);

  await getAuth()
    .deleteUser(TESTER.uid)
    .catch(() => undefined); // not there yet
  await getAuth().createUser(TESTER);
  console.log(`tester page: sign in as ${TESTER.email} / ${TESTER.password} (emulator only)`);
}

seed().catch((error) => {
  console.error(error);
  process.exit(1);
});
