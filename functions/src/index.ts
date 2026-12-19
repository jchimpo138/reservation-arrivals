import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type DocumentReference } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { defineSecret, defineString } from 'firebase-functions/params';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest, type Request } from 'firebase-functions/v2/https';
import { validateFlight } from '../../shared/flight-validation';
import {
  claimSend,
  hashToken,
  invitationState,
  newInvitation,
  listSetting,
  pickOpenReservation,
  type Invitation,
  type Reservation,
} from './invitations';
import { sendToMrg, wakeMrg } from './mrg';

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
const MAX_TEST_INVITATIONS = 500;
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

/** Claims a link for one send, unless it stopped working, is already sending or is out of tries. */
function claim(ref: DocumentReference) {
  return db.runTransaction(async (transaction) => {
    const invitation = (await transaction.get(ref)).data() as Invitation | undefined;
    const reservation = invitation
      ? ((
          await transaction.get(db.collection('reservations').doc(invitation.reservationId))
        ).data() as Reservation | undefined)
      : undefined;
    const claimed = claimSend(invitation, reservation);
    if (claimed.result === 'ok') transaction.update(ref, claimed.changes);
    return claimed.result;
  });
}

/** How long to leave MRG alone after waking it, whichever link asks, so links can't flood it. */
const WAKE_EVERY_MS = 5 * 60_000;
/** Kept in memory, so each running copy of submitFlight (at most 5) has its own. */
let lastWake = 0;

/**
 * POST /api/flight {token, flight}
 * Checks the link again, validates the details, claims the link, forwards the details to MRG and
 * reports the outcome honestly. The link is marked used only after MRG confirms it received the
 * details; after any other outcome it stays active, so the guest can try again. A copy sent at the
 * same moment gets 409, and a link that has been tried MAX_ATTEMPTS times gets 429.
 *
 * With a working link but no flight, it only wakes MRG up, at most once per WAKE_EVERY_MS. The page
 * asks for this when the form opens, which also starts this function.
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

  const { flight } = req.body as { flight?: unknown };
  if (flight === undefined) {
    if (Date.now() - lastWake >= WAKE_EVERY_MS) {
      lastWake = Date.now();
      await wakeMrg();
    }
    res.status(204).end();
    return;
  }
  const checked = validateFlight(flight);
  if ('errors' in checked) {
    res.status(400).json({ errors: checked.errors });
    return;
  }

  const { reservationId } = link.invitation;
  const claimed = await claim(link.ref);
  if (claimed === 'sending' || claimed === 'limit') {
    logger.warn('Flight submission refused', { reservationId, reason: claimed });
    res.status(claimed === 'sending' ? 409 : 429).json({ outcome: claimed });
    return;
  }
  if (claimed !== 'ok') {
    res.status(403).json({ state: claimed });
    return;
  }

  const outcome = await sendToMrg(checked.flight, flightApiToken.value(), candidateName.value());
  logger.info('Flight submission', { reservationId, outcome });
  const sent = outcome === 'sent';
  try {
    await link.ref.update({ sendingUntil: null, ...(sent && { status: 'used' }) });
  } catch (error) {
    // The outcome stands either way. After a failed send, the link works again within a minute.
    // After a sent one, MRG has the details, but the link may still open the form.
    logger.error(
      sent
        ? 'Flight sent, but the invitation could not be marked used'
        : 'The invitation could not be released after a failed send',
      { reservationId, code: (error as { code?: unknown }).code },
    );
    res.json(sent ? { outcome, linkClosed: false } : { outcome });
    return;
  }
  res.json({ outcome });
});
