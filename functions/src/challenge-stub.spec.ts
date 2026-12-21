import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { outcomeOf } from './challenge';
import { answerAsChallengeStub, stubMode } from './challenge-stub';

vi.mock('firebase-functions', () => ({ logger: { info: vi.fn() } }));

/** Runs the stub on one request, and gives back what it answered. */
async function ask(method: string, body: unknown) {
  const reply = { status: 0, body: '' };
  const res = {
    status(code: number) {
      reply.status = code;
      return this;
    },
    send(text: string) {
      reply.body = text;
      return this;
    },
  };
  await answerAsChallengeStub({ method, body } as Request, res as unknown as Response, 0);
  return reply;
}

describe('stubMode', () => {
  it.each([
    [{ comments: 'test:500' }, '500'],
    [{ comments: 'Late arrival. TEST:422' }, '422'],
    [{ comments: 'test:no-reply' }, 'no-reply'],
    [{ comments: 'test:false' }, 'false'],
    [{ comments: 'test:401 please' }, '401'],
    [{ comments: 'test:teapot' }, 'true'],
    [{ comments: 'notest:500' }, 'true'],
    [{ comments: 'Car seat please' }, 'true'],
    [{}, 'true'],
    [null, 'true'],
  ])('%j -> %s', (flight, mode) => {
    expect(stubMode(flight)).toBe(mode);
  });
});

describe('answerAsChallengeStub', () => {
  it('answers true, which submitFlight reads as sent', async () => {
    const reply = await ask('POST', { comments: 'Car seat please' });
    expect(reply).toEqual({ status: 200, body: 'true' });
    expect(outcomeOf(reply.status, reply.body)).toBe('sent');
  });

  it.each([
    ['test:422', 'not-accepted'],
    ['test:401', 'not-sent'],
    ['test:500', 'problem'],
    ['test:false', 'problem'],
  ])('gives each outcome: %s -> %s', async (comments, outcome) => {
    const reply = await ask('POST', { comments });
    expect(outcomeOf(reply.status, reply.body)).toBe(outcome);
  });

  it('answers a wake-up GET with true, like the real one', async () => {
    expect(await ask('GET', undefined)).toEqual({ status: 200, body: 'true' });
  });

  it('answers no-reply only after the wait', async () => {
    vi.useFakeTimers();
    let answered = false;
    const res = {
      status: () => res,
      send: () => ((answered = true), res),
    };
    const done = answerAsChallengeStub(
      { method: 'POST', body: { comments: 'test:no-reply' } } as Request,
      res as unknown as Response,
    );
    await vi.advanceTimersByTimeAsync(34_000);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(answered).toBe(true);
    vi.useRealTimers();
  });
});
