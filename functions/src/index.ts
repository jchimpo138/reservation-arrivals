import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { defineSecret, defineString } from 'firebase-functions/params';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest, type Request } from 'firebase-functions/v2/https';
import { validateFlight } from '../../shared/flight';
import {
  hashToken,
  invitationState,
  newInvitation,
  listSetting,
  pickOpenReservation,
  type Invitation,
  type Reservation,
} from './invitations';
import { sendToMrg } from './mrg';

// At most 5 copies of each function run at once, which keeps the bill bounded.
setGlobalOptions({ region: 'us-central1', maxInstances: 5 });

initializeApp();
const db = getFirestore();

/** Where invitation links point, e.g. http://localhost:4300 in development. */
const appUrl = defineString('APP_URL');
/** Sent in MRG's `candidate` header: `Test Candidate` in development. */
const candidateName = defineString('CANDIDATE_NAME');
/** MRG's API token. Only submitFlight can read it, and it never reaches the browser. */
const flightApiToken = defineSecret('FLIGHT_API_TOKEN');
/** Seeded test reservations testers can get magic links for, e.g. `test-1,test-2`. Empty: none. */
const testReservations = defineString('TEST_RESERVATIONS', { default: '' });
/** The most test invitations ever created across TEST_RESERVATIONS; after that, none are available. */
const MAX_TEST_INVITATIONS = 50;
/** Firebase Auth user IDs allowed to create magic links, e.g. `tester-1`. Empty: nobody. */
const testerUids = defineString('TESTER_UIDS', { default: '' });

/**
 * The token from a JSON request body like {"token": "..."}. Anything else, including a plain
 * HTML form post, counts as no token.
 */
function tokenFrom(req: Request): string {
  if (!req.is('application/json')) return '';
  const token = (req.body as { token?: unknown } | undefined)?.token;
  return typeof token === 'string' && token.length > 0 && token.length <= 100 ? token : '';
}

/** Reads the invitation for a token, and its reservation, and says what the link can do. Changes nothing. */
async function checkLink(token: string) {
  if (!token) return { state: invitationState(undefined, undefined) };
  const ref = db.collection('invitations').doc(hashToken(token));
  const invitation = (await ref.get()).data() as Invitation | undefined;
  const reservation = invitation
    ? ((await db.collection('reservations').doc(invitation.reservationId).get()).data() as
        Reservation | undefined)
    : undefined;
  return { state: invitationState(invitation, reservation), ref, invitation, reservation };
}

/**
 * POST /api/invitation {token}
 * Checks a link when the guest opens it. It never uses up, changes or extends the link.
 * The guest's name is returned only when the link can be used.
 */
export const checkInvitation = onRequest(async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const { state, reservation } = await checkLink(tokenFrom(req));
  res.json(state === 'ok' ? { state, name: reservation?.name } : { state });
});

/** The user ID from a valid `Authorization: Bearer <Firebase ID token>` header, or null. */
async function signedInUid(req: Request): Promise<string | null> {
  const idToken = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (!idToken) return null;
  try {
    // true: a disabled account, or one whose sign-ins were revoked, is refused at once.
    return (await getAuth().verifyIdToken(idToken, true)).uid;
  } catch {
    return null;
  }
}

/**
 * POST /api/magic-link
 * For the tester page. Needs a signed-in Firebase account (401 otherwise) whose user ID is listed
 * in TESTER_UIDS (403 otherwise). Creates a normal invitation for a random open reservation from
 * TEST_RESERVATIONS and returns its link. The request body is ignored, so the browser chooses
 * nothing, and other invitations are never touched. At most MAX_TEST_INVITATIONS are created in
 * total, counted from the existing invitations for those reservations (used or not).
 */
export const generateMagicLink = onRequest(async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const uid = await signedInUid(req);
  if (!uid) {
    res.status(401).json({ error: 'sign-in-required' });
    return;
  }
  if (!listSetting(testerUids.value()).includes(uid)) {
    logger.warn('Magic link refused: account is not a tester', { uid });
    res.status(403).json({ error: 'not-a-tester' });
    return;
  }

  const ids = listSetting(testReservations.value());
  const refs = ids.map((id) => db.collection('reservations').doc(id));
  const snapshots = refs.length ? await db.getAll(...refs) : [];
  const reservationId = pickOpenReservation(
    snapshots.map((s) => ({ id: s.id, reservation: s.data() as Reservation | undefined })),
  );
  const issued = reservationId
    ? (await db.collection('invitations').where('reservationId', 'in', ids).count().get()).data()
        .count
    : 0;
  if (!reservationId || issued >= MAX_TEST_INVITATIONS) {
    res.json({ state: 'unavailable' });
    return;
  }

  const next = newInvitation(reservationId);
  await db.collection('invitations').doc(next.id).create(next.invitation);
  logger.info('Magic link created', { reservationId, uid });
  res.json({ link: `${appUrl.value()}/invite#${next.token}` });
});

/**
 * POST /api/flight {token, flight}
 * Checks the link again, validates the details, forwards them to MRG and reports the outcome
 * honestly. The link is marked used only after MRG confirms it received the details; after any
 * other outcome it stays active, so the guest can try again.
 */
export const submitFlight = onRequest({ secrets: [flightApiToken] }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const link = await checkLink(tokenFrom(req));
  if (link.state !== 'ok' || !link.ref || !link.invitation) {
    res.status(403).json({ state: link.state });
    return;
  }

  const checked = validateFlight((req.body as { flight?: unknown }).flight);
  if ('errors' in checked) {
    res.status(400).json({ errors: checked.errors });
    return;
  }

  const { reservationId } = link.invitation;
  const outcome = await sendToMrg(checked.flight, flightApiToken.value(), candidateName.value());
  logger.info('Flight submission', { reservationId, outcome });
  if (outcome !== 'sent') {
    res.json({ outcome });
    return;
  }
  try {
    await link.ref.update({ status: 'used' });
  } catch (error) {
    // MRG has the details, so this is not a failed send. The link may still open the form.
    logger.error('Flight sent, but the invitation could not be marked used', {
      reservationId,
      code: (error as { code?: unknown }).code,
    });
    res.json({ outcome, linkClosed: false });
    return;
  }
  res.json({ outcome });
});
