import { initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import {
  FieldPath,
  getFirestore,
  type DocumentReference,
  type QueryDocumentSnapshot,
  type Transaction,
} from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { defineSecret, defineString } from 'firebase-functions/params';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest, type Request } from 'firebase-functions/v2/https';
import { validateFlight } from '../../shared/flight-validation';
import {
  checkinDateFor,
  claimSend,
  hashToken,
  invitationState,
  newConfirmationNumber,
  newInvitation,
  listSetting,
  BLANK_FLIGHT,
  type Customer,
  type Invitation,
  type Reservation,
} from './invitations';
import { sendToChallenge, wakeChallenge } from './challenge';
import { answerAsChallengeStub } from './challenge-stub';

// At most 5 copies of each function run at once, which keeps the bill bounded.
setGlobalOptions({ region: 'us-central1', maxInstances: 5 });

initializeApp();
const db = getFirestore();

/** Where invitation links point, e.g. http://localhost:4300 in development. */
const appUrl = defineString('APP_URL');
/** Sent in the challenge endpoint's `candidate` header: `Test Candidate` in development. */
const candidateName = defineString('CANDIDATE_NAME');
/**
 * The challenge endpoint's API token. Only submitFlight can read it, and it never reaches the
 * browser.
 */
const flightApiToken = defineSecret('FLIGHT_API_TOKEN');
/** The most invitations ever kept; after that, none are available. */
const MAX_INVITATIONS = 500;
/** How many reservations generateMagicLink reads per page when scanning from a random cursor. */
const RESERVATION_PAGE_SIZE = 5;
/** Firebase Auth user IDs allowed to create magic links, e.g. `tester-1`. Empty: nobody. */
const testerUids = defineString('TESTER_UIDS', { default: '' });
/** Google Workspace email domain allowed to use tester endpoints. */
const ALLOWED_GOOGLE_DOMAIN = 'monsterrg.com';

/** A random ID in fakeGuests()'s MR-40000000..MR-89999999 range, used as a cursor. */
function randomReservationCursor(): string {
  return `MR-${40_000_000 + Math.floor(Math.random() * 50_000_000)}`;
}

/**
 * Picks an open (blank-flight) reservation that has no invitation, starting from a random
 * document-ID cursor and wrapping around to the start of the collection. Null when there are none:
 * two links never share a reservation, or both could send a flight for it.
 */
async function pickOpenReservation(
  transaction: Transaction,
  cursor = randomReservationCursor(),
): Promise<{ id: string; data: Reservation } | null> {
  const reservations = db.collection('reservations');
  const invitations = db.collection('invitations');
  const seen = new Set<string>();

  const scanRange = async (op: '>=' | '<') => {
    let lastDoc: QueryDocumentSnapshot | undefined;
    while (true) {
      let query = reservations
        .where('flightNumber', '==', null)
        .where(FieldPath.documentId(), op, cursor)
        .orderBy(FieldPath.documentId())
        .limit(RESERVATION_PAGE_SIZE);
      if (lastDoc) query = query.startAfter(lastDoc);

      const snap = await transaction.get(query);
      if (snap.empty) return null;

      const open: { id: string; data: Reservation }[] = [];
      for (const doc of snap.docs) {
        if (seen.has(doc.id)) continue;
        seen.add(doc.id);
        const data = doc.data() as Reservation;
        if (data.flightNumber === null) open.push({ id: doc.id, data });
      }

      if (open.length > 0) {
        const openIds = open.map((r) => r.id);
        const invitedSnap = await transaction.get(
          invitations.where('reservationId', 'in', openIds).select('reservationId'),
        );
        const invitedIds = new Set(
          invitedSnap.docs.map((doc) => doc.get('reservationId') as string),
        );
        const uninvited = open.find((r) => !invitedIds.has(r.id));
        if (uninvited) return uninvited;
      }

      if (snap.docs.length < RESERVATION_PAGE_SIZE) return null;
      lastDoc = snap.docs[snap.docs.length - 1];
    }
  };

  return (await scanRange('>=')) ?? (await scanRange('<'));
}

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
 * The guest's name and check-in day are returned only when the link can be used.
 */
export const checkInvitation = onRequest(async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const { state, reservation } = await checkLink(tokenFrom(req));
  if (state !== 'ok' || !reservation) {
    res.json({ state });
    return;
  }
  const customer = await db.collection('customers').doc(reservation.customerId).get();
  const name = (customer.data() as Customer | undefined)?.name;
  res.json({ state, name, checkinDate: reservation.checkinDate });
});

/** unavailable: the sign-in couldn't be checked, which isn't the tester's fault. */
type TesterAuthResult = 'authorized' | 'unauthenticated' | 'forbidden' | 'unavailable';

/** Why Firebase refuses an ID token, besides a malformed one (see authorizeTester). */
const REFUSED_TOKEN = [
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/user-disabled',
  'auth/user-not-found',
];

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function hasAllowedGoogleDomain(email: string): boolean {
  const parts = normalizeEmail(email).split('@');
  if (parts.length !== 2) return false;
  const [localPart, domain] = parts;
  return localPart.length > 0 && !/\s/.test(localPart) && domain === ALLOWED_GOOGLE_DOMAIN;
}

function isAuthorizedGoogleTester(decoded: DecodedIdToken | null | undefined): boolean {
  if (!decoded) return false;
  if (decoded.firebase?.sign_in_provider !== 'google.com') return false;
  if (decoded.email_verified !== true) return false;
  if (typeof decoded.email !== 'string') return false;
  return hasAllowedGoogleDomain(decoded.email);
}

/**
 * Verifies the Bearer Firebase ID token (with revocation checking) and authorizes the caller if:
 * - Rule A: their UID is in TESTER_UIDS (provider-agnostic), or
 * - Rule B: they signed in with Google (`google.com`), have `email_verified === true`, and their
 *   normalized email domain is exactly `monsterrg.com`.
 * Otherwise denies by default.
 */
async function authorizeTester(req: Request): Promise<TesterAuthResult> {
  const idToken = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (!idToken) return 'unauthenticated';

  let decoded: DecodedIdToken;
  try {
    // true: a disabled account, or one whose sign-ins were revoked, is refused at once.
    decoded = await getAuth().verifyIdToken(idToken, true);
  } catch (error) {
    const { code = '', message = '' } = error as { code?: string; message?: string };
    // Firebase uses this code for a bad token, but also when it can't fetch Google's keys to check
    // one. Only a bad token's message names the ID token.
    const badToken = code === 'auth/argument-error' && message.includes('ID token');
    if (badToken || REFUSED_TOKEN.includes(code)) return 'unauthenticated';
    logger.error('A tester sign-in could not be checked', { code });
    return 'unavailable';
  }

  if (typeof decoded?.uid === 'string' && listSetting(testerUids.value()).includes(decoded.uid)) {
    return 'authorized';
  }

  if (isAuthorizedGoogleTester(decoded)) {
    return 'authorized';
  }

  return 'forbidden';
}

/**
 * POST checkTesterAuth
 * Read-only authorization check for the tester page. Needs a signed-in Firebase account (401
 * otherwise) authorized via TESTER_UIDS or a verified Google account at @monsterrg.com (403
 * otherwise). 503 if the sign-in couldn't be checked. Never reads or modifies Firestore.
 */
export const checkTesterAuth = onRequest(async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const auth = await authorizeTester(req);
  if (auth === 'unauthenticated') {
    res.status(401).json({ error: 'sign-in-required' });
    return;
  }
  if (auth === 'unavailable') {
    res.status(503).json({ error: 'try-again' });
    return;
  }
  if (auth !== 'authorized') {
    logger.warn('Tester auth refused: account is not a tester');
    res.status(403).json({ error: 'not-a-tester' });
    return;
  }
  res.json({ authorized: true });
});

/**
 * POST /api/magic-link
 * For the tester page. Needs a signed-in Firebase account (401 otherwise) authorized via
 * TESTER_UIDS or a verified Google account at @monsterrg.com (403 otherwise), or 503 if the sign-in
 * couldn't be checked. Creates an invitation for a random reservation with a blank flight and no
 * invitation yet, moves its check-in to a week from now, and returns the link with the database
 * record it is for, so a tester can see that it's tied to one. The request body is ignored, so the
 * browser chooses nothing, and other invitations are never touched. At most MAX_INVITATIONS are
 * created, used or not.
 */
export const generateMagicLink = onRequest(async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const auth = await authorizeTester(req);
  if (auth === 'unauthenticated') {
    res.status(401).json({ error: 'sign-in-required' });
    return;
  }
  if (auth === 'unavailable') {
    res.status(503).json({ error: 'try-again' });
    return;
  }
  if (auth !== 'authorized') {
    logger.warn('Magic link refused: account is not a tester');
    res.status(403).json({ error: 'not-a-tester' });
    return;
  }

  // All in one transaction, so requests at the same moment can't share a reservation or go past
  // MAX_INVITATIONS.
  const made = await db.runTransaction(async (transaction) => {
    const invitations = db.collection('invitations');
    const { count } = (await transaction.get(invitations.count())).data();
    const picked = count < MAX_INVITATIONS ? await pickOpenReservation(transaction) : null;
    if (!picked) return null;

    const reservationId = picked.id;
    const { customerId } = picked.data;
    const customer = (await transaction.get(db.collection('customers').doc(customerId))).data() as
      Customer | undefined;
    const checkinDate = checkinDateFor();
    const { id, token, invitation } = newInvitation(reservationId);
    transaction.create(invitations.doc(id), invitation);
    // In production the CRM would email the guest a week before check-in. Creating a link stands in
    // for that, so check-in moves to a week from now.
    transaction.update(db.collection('reservations').doc(reservationId), { checkinDate });
    const { name, email } = customer ?? {};
    return { token, record: { reservationId, checkinDate, customerId, name, email } };
  });
  if (!made) {
    res.json({ state: 'unavailable' });
    return;
  }
  const { token, record } = made;
  logger.info('Magic link created', { reservationId: record.reservationId });
  res.json({ link: `${appUrl.value()}/flight#${token}`, record });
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

/**
 * How long to leave the challenge endpoint alone after waking it, whichever link asks, so links
 * can't flood it.
 */
const WAKE_EVERY_MS = 5 * 60_000;
/** Kept in memory, so each running copy of submitFlight (at most 5) has its own. */
let lastWake = 0;

/**
 * POST /api/flight {token, flight}
 * Checks the link again, validates the details, claims the link, forwards the details to the
 * challenge endpoint and reports the outcome honestly. The link is marked used only after the
 * challenge endpoint confirms it received the details; after any other outcome it stays active, so
 * the guest can try again. A copy sent at the same moment gets 409, and a link that has been tried
 * MAX_ATTEMPTS times gets 429.
 *
 * With a working link but no flight, it only wakes the challenge endpoint up, at most once per
 * WAKE_EVERY_MS. The page asks for this when the form opens, which also starts this function.
 */
export const submitFlight = onRequest({ secrets: [flightApiToken] }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const link = await checkLink(tokenFrom(req));
  if (link.state !== 'ok' || !link.ref || !link.invitation) {
    logger.info('Flight submission rejected', {
      state: link.state,
      ...(link.invitation && { reservationId: link.invitation.reservationId }),
    });
    res.status(403).json({ state: link.state });
    return;
  }

  const { flight } = req.body as { flight?: unknown };
  if (flight === undefined) {
    if (Date.now() - lastWake >= WAKE_EVERY_MS) {
      lastWake = Date.now();
      await wakeChallenge();
    }
    res.status(204).end();
    return;
  }
  const { reservationId } = link.invitation;
  const checked = validateFlight(flight);
  if ('errors' in checked) {
    const fields = Object.keys(checked.errors);
    logger.info('Flight submission invalid', {
      reservationId,
      ...(fields.length ? { fields } : { extraFields: true }),
    });
    res.status(400).json({ errors: checked.errors });
    return;
  }

  const claimed = await claim(link.ref);
  if (claimed === 'sending' || claimed === 'limit') {
    logger.warn('Flight submission refused', { reservationId, reason: claimed });
    res.status(claimed === 'sending' ? 409 : 429).json({ outcome: claimed });
    return;
  }
  if (claimed !== 'ok') {
    logger.info('Flight submission rejected', { state: claimed, reservationId });
    res.status(403).json({ state: claimed });
    return;
  }

  const outcome = await sendToChallenge(
    checked.flight,
    flightApiToken.value(),
    candidateName.value(),
  );
  logger.info('Flight submission', { reservationId, outcome });
  const sent = outcome === 'sent';
  // Only someone who has just sent a flight sees the reservation ID, not everyone who opens a link.
  const reply = sent ? { outcome, reservationId } : { outcome };
  const confirmationNumber = sent ? newConfirmationNumber() : undefined;
  try {
    const batch = db.batch(); // Both changes or neither.
    batch.update(link.ref, { sendingUntil: null, ...(sent && { status: 'used' }) });
    if (sent) {
      const reservation = db.collection('reservations').doc(reservationId);
      batch.update(reservation, { ...BLANK_FLIGHT, ...checked.flight, confirmationNumber });
    }
    await batch.commit();
  } catch (error) {
    // The outcome stands either way. After a failed send, the link works again within a minute.
    // After a sent one, the challenge endpoint has the details, but the link may still open the
    // form.
    logger.error(
      sent
        ? 'Flight sent, but it could not be saved and the invitation marked used'
        : 'The invitation could not be released after a failed send',
      { reservationId, code: (error as { code?: unknown }).code },
    );
    // No confirmation number, because there is no record of it.
    res.json(sent ? { ...reply, linkClosed: false } : reply);
    return;
  }
  res.json({ ...reply, ...(confirmationNumber && { confirmationNumber }) });
});

/**
 * Emulator only: a stand-in for the challenge endpoint, which the local settings point
 * submitFlight at (CHALLENGE_URL). Outside the emulator this is undefined, so it is never deployed.
 */
export const challengeStub =
  process.env.FUNCTIONS_EMULATOR === 'true' ? onRequest(answerAsChallengeStub) : undefined;
