// Development only. Fills the emulator's demo user database with made-up guests whose flights are
// blank, prints a link for three of them, and creates the tester account in the Auth emulator
// (TESTER_UIDS). Run with the emulators started: npm --prefix functions run seed
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { fakeGuests } from './fake-guests';
import { checkinDateFor, newInvitation } from './invitations';

const APP_URL = 'http://localhost:4300';
const DAY_MS = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);

const { customers, reservations } = fakeGuests();
const [ready, expired, checkedIn] = reservations;
ready.data.checkinDate = checkinDateFor(); // As when a tester creates the link.
checkedIn.data.checkinDate = inDays(-2);

// Links for trying each case. A link issued 9 days ago has already expired.
const links = [
  { id: ready.id, note: 'ready to use', issuedDaysAgo: 0 },
  { id: expired.id, note: 'expired', issuedDaysAgo: 9 },
  { id: checkedIn.id, note: 'closed: check-in day has passed', issuedDaysAgo: 0 },
];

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

  await db.recursiveDelete(db.collection('customers'));
  await db.recursiveDelete(db.collection('reservations'));
  await db.recursiveDelete(db.collection('invitations'));

  const batch = db.batch();
  for (const { id, data } of customers) batch.set(db.collection('customers').doc(id), data);
  for (const { id, data } of reservations) batch.set(db.collection('reservations').doc(id), data);
  await batch.commit();
  console.log(
    `${customers.length} made-up customers, ${reservations.length} reservations with a blank flight`,
  );

  for (const { id, note, issuedDaysAgo } of links) {
    const { token, id: hash, invitation } = newInvitation(id, Date.now() - issuedDaysAgo * DAY_MS);
    await db.collection('invitations').doc(hash).set(invitation);
    console.log(`${id}  ${note}\n  ${APP_URL}/flight#${token}`);
  }

  await getAuth()
    .deleteUser(TESTER.uid)
    .catch(() => undefined); // not there yet
  await getAuth().createUser(TESTER);
  console.log(
    `tester page: ${APP_URL}/tester, sign in as ${TESTER.email} / ${TESTER.password} (emulator only)`,
  );
  console.log(
    'Flights go to a challenge stub. For a failure, put test:422, test:401, test:500,',
    'test:false or test:no-reply in Comments.',
  );
}

seed().catch((error) => {
  console.error(error);
  process.exit(1);
});
