import { createHash, randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';

/** A simulated MRG reservation: reservations/{reservationId}. */
export interface Reservation {
  name: string; // shown to the guest in the welcome
  userId: string;
  email: string;
  arrivalDate: string; // YYYY-MM-DD
  eligible: boolean;
}

/** invitations/{tokenHash}. The raw token is never stored, only its hash. */
export interface Invitation {
  reservationId: string;
  expiresAt: Timestamp;
  status: 'active' | 'used' | 'replaced';
}

const VALID_DAYS = 7;
const DAY_MS = 86_400_000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A new invitation. The token goes in the link; its hash is the document ID. */
export function newInvitation(reservationId: string, now = Date.now()) {
  const token = randomBytes(32).toString('base64url');
  const invitation: Invitation = {
    reservationId,
    status: 'active',
    expiresAt: Timestamp.fromMillis(now + VALID_DAYS * DAY_MS),
  };
  return { token, id: hashToken(token), invitation };
}

/** Whether the reservation still takes flight details: eligible, and the arrival date (UTC) hasn't passed. */
export function isOpen(reservation: Reservation | undefined, now = Date.now()): boolean {
  return (
    !!reservation?.eligible && reservation.arrivalDate >= new Date(now).toISOString().slice(0, 10)
  );
}

/** What a link can do. Only `ok` lets the guest see the form and send flight details. */
export type InvitationState = 'ok' | 'invalid' | 'used' | 'expired' | 'replaced' | 'closed';

/** Checks a link: it must exist and be active, unexpired, and for a reservation that is open. */
export function invitationState(
  invitation: Invitation | undefined,
  reservation: Reservation | undefined,
  now = Date.now(),
): InvitationState {
  if (!invitation) return 'invalid';
  if (invitation.status === 'used' || invitation.status === 'replaced') return invitation.status;
  if (invitation.status !== 'active') return 'invalid';
  if (invitation.expiresAt.toMillis() <= now) return 'expired';
  if (!isOpen(reservation, now)) return 'closed';
  return 'ok';
}

/** The IDs in a comma-separated setting such as `test-1, test-2` (TEST_RESERVATIONS, TESTER_UIDS). */
export function listSetting(setting: string): string[] {
  return setting
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

/** A random one of the candidates that is still open (see isOpen), or null if none is. */
export function pickOpenReservation(
  candidates: { id: string; reservation: Reservation | undefined }[],
  now = Date.now(),
  random = Math.random,
): string | null {
  const open = candidates.filter(({ reservation }) => isOpen(reservation, now));
  return open.length ? open[Math.floor(random() * open.length)].id : null;
}
