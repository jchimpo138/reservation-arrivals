import { logger } from 'firebase-functions';
import type { FlightInfoPayload } from '../../shared/flight-validation';

export const CHALLENGE_URL = 'https://us-central1-crm-sdk.cloudfunctions.net/flightInfoChallenge';

/**
 * Where to send flights. Only in the emulator can the local settings (CHALLENGE_URL) point
 * elsewhere, such as the challenge stub. Deployed code always uses the real one.
 */
export function challengeUrl(env = process.env): string {
  return (env.FUNCTIONS_EMULATOR === 'true' && env.CHALLENGE_URL) || CHALLENGE_URL;
}

/**
 * - sent: the challenge endpoint replied 200 with body `true`, the only reply known to mean
 *   success.
 * - not-accepted: the challenge endpoint rejected the details (422). Nothing was stored.
 * - not-sent: certainly not stored (any other 4xx, or the connection was never made).
 * - problem: anything else. The details may or may not have arrived.
 */
export type Outcome = 'sent' | 'not-accepted' | 'not-sent' | 'problem';

export function outcomeOf(status: number, body: string): Outcome {
  if (status === 200 && body.trim() === 'true') return 'sent';
  if (status === 422) return 'not-accepted';
  if (status >= 400 && status < 500) return 'not-sent';
  return 'problem';
}

/**
 * Starts the challenge endpoint up before the guest sends anything, because a cold start has taken
 * over 10 seconds. The challenge endpoint answers a GET without doing anything, so this carries no
 * token and no guest details.
 */
export async function wakeChallenge(url = challengeUrl()): Promise<void> {
  try {
    await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  } catch {
    // Only a head start: sending reports any real problem.
  }
}

// Errors that mean the request never reached the challenge endpoint.
const NEVER_CONNECTED = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH'];

export async function sendToChallenge(
  flight: FlightInfoPayload,
  token: string,
  candidate: string,
  url = challengeUrl(),
): Promise<Outcome> {
  let outcome: Outcome;
  let status: number | undefined;
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', token, candidate },
      body: JSON.stringify(flight),
      // A followed redirect would turn the POST into a GET, which the challenge endpoint also
      // answers with `true`.
      redirect: 'manual',
      // The challenge endpoint normally replies within a second, but has taken over 10 to start up
      // after a quiet spell.
      signal: AbortSignal.timeout(30_000),
    });
    status = response.status;
    outcome = outcomeOf(status, await response.text().catch(() => ''));
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code ?? '';
    outcome = NEVER_CONNECTED.includes(code) ? 'not-sent' : 'problem';
  }
  // Trying again can't fix this one, so make it easy to find in the logs.
  if (status === 401)
    logger.error('The challenge endpoint refused the API token: check FLIGHT_API_TOKEN');
  // Never log the token or the guest's details.
  logger.info('Challenge endpoint reply', { status, outcome, ms: Date.now() - started });
  return outcome;
}
