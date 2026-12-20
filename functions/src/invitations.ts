import { createHash, randomBytes, randomInt } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { arrivalDates, type FlightInfoPayload } from '../../shared/flight-validation';

/** The flight details a reservation is missing until the guest sends them: null means blank. */
export type SavedFlight = {
  [Field in keyof Required<FlightInfoPayload>]: Required<FlightInfoPayload>[Field] | null;
} & {
  /** Ours, standing in for the one a CRM would issue. The challenge endpoint never gets it. */
  confirmationNumber: string | null;
};

export const BLANK_FLIGHT: SavedFlight = {
  airline: null,
  flightNumber: null,
  arrivalDate: null,
  arrivalTime: null,
  numOfGuests: null,
  comments: null,
  confirmationNumber: null,
};

// The demo user database stands in for Monster Reservations' CRM. Everyone in it is made up.

/** customers/{customerId}. A customer can have several reservations. */
export interface Customer {
  name: string; // shown to the guest in the welcome
  email: string;
}

/** reservations/{reservationId}. */
export interface Reservation extends SavedFlight {
  customerId: string;
  checkinDate: string; // YYYY-MM-DD. The flight can arrive on another day.
}

/** invitations/{tokenHash}. The raw token is never stored, only its hash. */
export interface Invitation {
  reservationId: string;
  expiresAt: Timestamp;
  status: 'active' | 'used';
  /** How many times details were sent to the challenge endpoint with it. Missing: none. */
  attempts?: number;
  /** Set while details are being sent, so a second copy is refused. */
  sendingUntil?: Timestamp | null;
}

/** How long before check-in the guest is emailed their link. */
const EMAILED_DAYS_BEFORE = 7;
/** One day more, so the link still works through the whole check-in day. */
const VALID_DAYS = EMAILED_DAYS_BEFORE + 1;
const DAY_MS = 86_400_000;
/**
 * The most times one link can send details to the challenge endpoint, so it can't be used to flood
 * it.
 */
export const MAX_ATTEMPTS = 20;
/** As long as submitFlight can run, so a send that crashed stops blocking the link after it. */
const SENDING_MS = 60_000;

// No 0, O, 1, I or L, which are easily mixed up when read out.
const CONFIRMATION_CHARACTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** A new confirmation number, such as FL-7K3M9QXP. */
export function newConfirmationNumber(): string {
  const pick = () => CONFIRMATION_CHARACTERS[randomInt(CONFIRMATION_CHARACTERS.length)];
  return `FL-${Array.from({ length: 8 }, pick).join('')}`;
}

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

/** The check-in day (YYYY-MM-DD) of a guest who is emailed now, going by the date in US Eastern time. */
export function checkinDateFor(now = Date.now()): string {
  const checkin = new Date(now + EMAILED_DAYS_BEFORE * DAY_MS);
  return checkin.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

/** Whether the reservation is waiting for a flight: none yet, and check-in day isn't over everywhere. */
export function isOpen(reservation: Reservation | undefined, now = Date.now()): boolean {
  return (
    !!reservation && !reservation.flightNumber && reservation.checkinDate >= arrivalDates(now).min
  );
}

/** What a link can do. Only `ok` lets the guest see the form and send flight details. */
export type InvitationState = 'ok' | 'invalid' | 'used' | 'expired' | 'closed';

/** Checks a link: it must exist and be active, unexpired, and for a reservation that is open. */
export function invitationState(
  invitation: Invitation | undefined,
  reservation: Reservation | undefined,
  now = Date.now(),
): InvitationState {
  if (!invitation) return 'invalid';
  if (invitation.status === 'used') return 'used';
  if (invitation.status !== 'active') return 'invalid';
  if (reservation?.flightNumber) return 'used'; // Sent with another link.
  if (invitation.expiresAt.toMillis() <= now) return 'expired';
  if (!isOpen(reservation, now)) return 'closed';
  return 'ok';
}

/**
 * Whether a link can send details to the challenge endpoint right now, and if so, the changes that
 * claim it. Read and write in one transaction, so two copies sent at the same moment can't both
 * claim it.
 */
export function claimSend(
  invitation: Invitation | undefined,
  reservation: Reservation | undefined,
  now = Date.now(),
):
  | { result: 'ok'; changes: Partial<Invitation> }
  | { result: 'sending' | 'limit' | Exclude<InvitationState, 'ok'> } {
  const state = invitationState(invitation, reservation, now);
  if (state !== 'ok') return { result: state };
  if ((invitation?.sendingUntil?.toMillis() ?? 0) > now) return { result: 'sending' };
  const attempts = invitation?.attempts ?? 0;
  if (attempts >= MAX_ATTEMPTS) return { result: 'limit' };
  return {
    result: 'ok',
    changes: { attempts: attempts + 1, sendingUntil: Timestamp.fromMillis(now + SENDING_MS) },
  };
}

/** The IDs in a comma-separated setting such as `uid-1, uid-2` (TESTER_UIDS). */
export function listSetting(setting: string): string[] {
  return setting
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

/**
 * A random one of these reservations, or null if there are none. One that already has a link is
 * picked only when they all do, so testers don't share a guest.
 */
export function pickReservation(
  ids: string[],
  invited: Set<string>,
  random = Math.random,
): string | null {
  const uninvited = ids.filter((id) => !invited.has(id));
  const choices = uninvited.length ? uninvited : ids;
  return choices[Math.floor(random() * choices.length)] ?? null;
}
