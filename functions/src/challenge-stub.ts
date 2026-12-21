import type { Request, Response } from 'express';
import { logger } from 'firebase-functions';

/** What the challenge stub answers to each `test:<mode>` in the comments. */
const REPLIES = {
  true: { status: 200, body: 'true' },
  false: { status: 200, body: 'false' },
  '422': { status: 422, body: 'false' },
  '401': { status: 401, body: '' },
  '500': { status: 500, body: '' },
} as const;

export type StubMode = keyof typeof REPLIES | 'no-reply';

/** The `test:<mode>` in a flight's comments, such as `test:500`. Without one, `true`. */
export function stubMode(flight: unknown): StubMode {
  const comments = (flight as { comments?: unknown } | null)?.comments;
  const mode = typeof comments === 'string' ? /\btest:([\w-]+)/i.exec(comments)?.[1] : undefined;
  const asked = mode?.toLowerCase() ?? 'true';
  return asked === 'no-reply' || Object.hasOwn(REPLIES, asked) ? (asked as StubMode) : 'true';
}

/**
 * Stands in for the challenge endpoint in the emulator, so local sends never reach the real one.
 * Like the real one, it answers anything but a POST with `true`. A POST gets `true` unless its
 * comments ask for another reply. `no-reply` answers only after `wait`, once submitFlight's 30
 * seconds are up.
 */
export async function answerAsChallengeStub(req: Request, res: Response, wait = 35_000) {
  // Never log the token header.
  if (req.method !== 'POST') {
    logger.info('Challenge stub woken', { method: req.method });
    res.status(200).send('true');
    return;
  }
  const mode = stubMode(req.body);
  logger.info('Challenge stub', { mode });
  if (mode === 'no-reply') {
    await new Promise((done) => setTimeout(done, wait));
    res.status(200).send('true');
    return;
  }
  const { status, body } = REPLIES[mode];
  res.status(status).send(body);
}
