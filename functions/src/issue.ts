// Operator tool, run on your own computer: creates or updates a simulated reservation and issues
// one invitation link for it. Nothing is written without --write. See "Issuing a link yourself" in
// docs/setup.md.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { arrivalDates, isRealDay } from '../../shared/flight-validation';
import { newInvitation, type Reservation } from './invitations';

const USAGE =
  'Usage, from the functions folder after npm run build:\n' +
  '  node lib/functions/src/issue.js --project <id> --reservation <id>\n' +
  '         [--name <guest name> --email <address> --arrival YYYY-MM-DD [--not-eligible] [--user <id>]]\n' +
  '         [--write]';
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const EMULATOR_HOST = '127.0.0.1:8280';

export interface IssueRequest {
  project: string;
  reservationId: string;
  /** Present when the reservation should be created or updated; absent to reuse an existing one. */
  details?: Reservation;
  write: boolean;
}

/** Reads and checks the command-line options. Throws with a plain message if anything is wrong. */
export function parseIssueArgs(args: string[], now = Date.now()): IssueRequest {
  const { values } = parseArgs({
    args,
    strict: true,
    options: {
      project: { type: 'string' },
      reservation: { type: 'string' },
      name: { type: 'string' },
      email: { type: 'string' },
      arrival: { type: 'string' },
      user: { type: 'string' },
      'not-eligible': { type: 'boolean', default: false },
      write: { type: 'boolean', default: false },
    },
  });
  const { project, reservation, name, email, arrival, user, write } = values;
  if (!project) throw new Error('--project is required.');
  if (!reservation || !ID.test(reservation)) {
    throw new Error('--reservation is required: up to 64 letters, digits, - or _.');
  }

  const givesDetails =
    [name, email, arrival, user].some((value) => value !== undefined) || values['not-eligible'];
  if (!givesDetails) return { project, reservationId: reservation, write };

  const guestName = name?.trim() ?? '';
  if (!guestName || guestName.length > 100) {
    throw new Error("--name is required: the guest's name, up to 100 characters.");
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('--email must be an email address.');
  }
  if (!arrival || !isRealDay(arrival)) {
    throw new Error('--arrival must be a real date written as YYYY-MM-DD.');
  }
  // The rule that closes links, so a link issued here isn't closed already.
  if (arrival < arrivalDates(now).min) throw new Error('--arrival has already passed.');
  const userId = user ?? `user-${reservation}`;
  if (!ID.test(userId)) throw new Error('--user: up to 64 letters, digits, - or _.');

  return {
    project,
    reservationId: reservation,
    write,
    details: {
      name: guestName,
      userId,
      email,
      arrivalDate: arrival,
      eligible: !values['not-eligible'],
    },
  };
}

/**
 * Which emulator to use, if any. A demo- project only ever uses the emulator; a real project is
 * refused while the emulator is in use, so local testing can never reach production by mistake.
 */
export function emulatorFor(project: string, emulatorHost: string | undefined): string | undefined {
  if (project.startsWith('demo-')) return emulatorHost || EMULATOR_HOST;
  if (emulatorHost) {
    throw new Error(
      `FIRESTORE_EMULATOR_HOST is set, so the real project ${project} is refused. ` +
        'Clear it to write to production.',
    );
  }
  return undefined;
}

/** The site address links point to: APP_URL from functions/.env.<project>, as the functions use. */
export function appUrlFor(project: string, envFileText: string | undefined): string {
  const url = envFileText === undefined ? undefined : parseEnv(envFileText)['APP_URL'];
  if (!url) throw new Error(`APP_URL is missing: set it in functions/.env.${project}.`);
  const isLocal = /localhost|127\.0\.0\.1/.test(url);
  if (!project.startsWith('demo-') && (!url.startsWith('https://') || isLocal)) {
    throw new Error(
      `APP_URL in functions/.env.${project} must be the live https:// address, not ${url}.`,
    );
  }
  return url.replace(/\/+$/, '');
}

/**
 * In one transaction: writes the reservation (if details were given), replaces any working link
 * for it, so at most one link ever works, and creates the new invitation. Only its hash is stored.
 */
async function issue(db: Firestore, { reservationId, details }: IssueRequest) {
  const reservationRef = db.collection('reservations').doc(reservationId);
  const next = newInvitation(reservationId);
  const replaced = await db.runTransaction(async (tx) => {
    const existing = await tx.get(reservationRef);
    if (!details && !existing.exists) {
      throw new Error(
        `reservation ${reservationId} doesn't exist. Give --name, --email and --arrival to create it.`,
      );
    }
    const active = await tx.get(
      db
        .collection('invitations')
        .where('reservationId', '==', reservationId)
        .where('status', '==', 'active'),
    );
    if (details) tx.set(reservationRef, details);
    for (const doc of active.docs) tx.update(doc.ref, { status: 'replaced' });
    tx.create(db.collection('invitations').doc(next.id), next.invitation);
    return active.size;
  });
  return { ...next, replaced };
}

async function main() {
  const request = parseIssueArgs(process.argv.slice(2));
  const emulator = emulatorFor(request.project, process.env['FIRESTORE_EMULATOR_HOST']);
  // Compiled to functions/lib/functions/src, so the .env files are three folders up.
  const envPath = join(__dirname, '..', '..', '..', `.env.${request.project}`);
  const appUrl = appUrlFor(
    request.project,
    existsSync(envPath) ? readFileSync(envPath, 'utf8') : undefined,
  );

  const { details } = request;
  console.log(
    `Project:     ${request.project} (${emulator ? `emulator ${emulator}` : 'PRODUCTION'})`,
  );
  console.log(
    `Reservation: ${request.reservationId}: ` +
      (details
        ? `create or update (${details.name}, ${details.email}, arrives ${details.arrivalDate}, ` +
          `${details.eligible ? 'eligible' : 'not eligible'}, user ${details.userId})`
        : 'existing, details unchanged'),
  );
  if (!request.write) {
    console.log('Dry run: nothing was written. Add --write to issue the link.');
    return;
  }

  if (emulator) process.env['FIRESTORE_EMULATOR_HOST'] = emulator;
  initializeApp({ projectId: request.project });
  const result = await issue(getFirestore(), request);

  console.log(
    `Issued. Earlier working links replaced: ${result.replaced}. ` +
      `Expires ${result.invitation.expiresAt.toDate().toISOString().replace('T', ' ').slice(0, 16)} UTC.`,
  );
  console.log('The link works like a password: send it privately, and only to its guest.');
  console.log(`${appUrl}/invite#${result.token}`);
}

if (require.main === module) {
  main().catch((error: Error) => {
    console.error(`Not issued: ${error.message}\n\n${USAGE}`);
    process.exitCode = 1;
  });
}
