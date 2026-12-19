// The real handlers, with Firestore replaced by an in-memory stand-in, sendToMrg by a mock and
// Firebase Auth's verifyIdToken by a mock, so nothing here can reach MRG, a database or Google.
import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashToken, type Invitation, type Reservation } from './invitations';

const fake = vi.hoisted(() => ({
  docs: new Map<string, object>(),
  failUpdate: false,
  sendToMrg: vi.fn(),
  wakeMrg: vi.fn(),
  verifyIdToken: vi.fn(),
}));

vi.mock('firebase-admin/app', () => ({ initializeApp: () => undefined }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => {
    const doc = (collection: string, id: string) => {
      const path = `${collection}/${id}`;
      return {
        id,
        get: async () => ({ id, data: () => fake.docs.get(path) }),
        update: async (changes: object) => {
          if (fake.failUpdate) throw Object.assign(new Error('unavailable'), { code: 14 });
          fake.docs.set(path, { ...fake.docs.get(path), ...changes });
        },
        // update() inside a transaction, which failUpdate doesn't affect.
        claim: (changes: object) => fake.docs.set(path, { ...fake.docs.get(path), ...changes }),
        create: async (data: object) => {
          if (fake.docs.has(path)) throw new Error('already exists');
          fake.docs.set(path, data);
        },
      };
    };
    let last: Promise<unknown> = Promise.resolve();
    return {
      // One at a time, as Firestore's locks make them behave for the same invitation.
      runTransaction: (work: (transaction: object) => Promise<unknown>) =>
        (last = last.then(() =>
          work({
            get: (ref: ReturnType<typeof doc>) => ref.get(),
            update: (ref: ReturnType<typeof doc>, changes: object) => ref.claim(changes),
          }),
        )),
      collection: (collection: string) => ({
        doc: (id: string) => doc(collection, id),
        // Only what generateMagicLink uses: where(field, 'in', values).count().get()
        where: (field: string, _in: string, values: string[]) => ({
          count: () => ({
            get: async () => ({
              data: () => ({
                count: [...fake.docs].filter(
                  ([path, data]) =>
                    path.startsWith(`${collection}/`) &&
                    values.includes((data as Record<string, string>)[field]),
                ).length,
              }),
            }),
          }),
        }),
      }),
      getAll: (...refs: ReturnType<typeof doc>[]) => Promise.all(refs.map((ref) => ref.get())),
    };
  },
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ verifyIdToken: fake.verifyIdToken }),
}));
vi.mock('./mrg', () => ({ sendToMrg: fake.sendToMrg, wakeMrg: fake.wakeMrg }));

import { checkInvitation, generateMagicLink, submitFlight } from './index';

process.env['FLIGHT_API_TOKEN'] = 'test-mrg-token';
process.env['CANDIDATE_NAME'] = 'Test Candidate';
process.env['APP_URL'] = 'http://localhost:4300';

const DAY_MS = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
const TOKEN = 'k'.repeat(43);
const INVITATION_PATH = `invitations/${hashToken(TOKEN)}`;
const FLIGHT = {
  airline: 'Delta',
  flightNumber: 'DL123',
  arrivalDate: inDays(30),
  arrivalTime: '14:30',
  numOfGuests: 2,
};

/** Stores one invitation for TOKEN and its reservation, with any changes given. */
function givenLink(invitation: Partial<Invitation> = {}, reservation: Partial<Reservation> = {}) {
  fake.docs.set('reservations/res-1', {
    name: 'Jordan Rivera',
    userId: 'user-1',
    email: 'guest1@example.test',
    arrivalDate: inDays(40),
    eligible: true,
    ...reservation,
  });
  fake.docs.set(INVITATION_PATH, {
    reservationId: 'res-1',
    status: 'active',
    expiresAt: Timestamp.fromMillis(Date.now() + DAY_MS),
    ...invitation,
  });
}

const statusOfLink = () => (fake.docs.get(INVITATION_PATH) as Invitation | undefined)?.status;

/** Calls a handler with a POST and returns the reply's status and JSON body. */
async function post(
  handler: unknown,
  body: unknown,
  contentType = 'application/json',
  headers: Record<string, string> = {},
) {
  const reply: { status: number; data?: unknown } = { status: 200 };
  const res = {
    headersSent: false,
    status: (code: number) => ((reply.status = code), res),
    json: (data: unknown) => ((reply.data = data), res),
    end: () => res,
    send: () => res,
  };
  const req = { method: 'POST', headers, body, is: (type: string) => type === contentType };
  await (handler as (req: unknown, res: unknown) => Promise<void>)(req, res);
  return reply;
}

// Every way a link can fail the check, with the state the guest is shown.
const BAD_LINKS: [string, () => void, string][] = [
  ['used', () => givenLink({ status: 'used' }), 'used'],
  ['replaced', () => givenLink({ status: 'replaced' }), 'replaced'],
  ['expired', () => givenLink({ expiresAt: Timestamp.fromMillis(Date.now() - 1) }), 'expired'],
  ['for a reservation not eligible', () => givenLink({}, { eligible: false }), 'closed'],
  ['for a reservation already arrived', () => givenLink({}, { arrivalDate: inDays(-2) }), 'closed'],
  ['unknown', () => undefined, 'invalid'],
];

beforeEach(() => {
  fake.docs.clear();
  fake.failUpdate = false;
  fake.sendToMrg.mockReset();
  fake.wakeMrg.mockReset();
  fake.verifyIdToken.mockReset();
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
  vi.spyOn(logger, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('checkInvitation', () => {
  it('gives the name for a usable link and changes nothing', async () => {
    givenLink();
    const before = structuredClone([...fake.docs]);
    expect(await post(checkInvitation, { token: TOKEN })).toEqual({
      status: 200,
      data: { state: 'ok', name: 'Jordan Rivera' },
    });
    expect([...fake.docs]).toEqual(before);
  });

  it('can be repeated: opening the link again still works', async () => {
    givenLink();
    await post(checkInvitation, { token: TOKEN });
    expect((await post(checkInvitation, { token: TOKEN })).data).toEqual({
      state: 'ok',
      name: 'Jordan Rivera',
    });
    expect(statusOfLink()).toBe('active');
  });

  it.each(BAD_LINKS)(
    'gives only the state, no name, for a link that is %s',
    async (_, setUp, state) => {
      setUp();
      expect(await post(checkInvitation, { token: TOKEN })).toEqual({
        status: 200,
        data: { state },
      });
    },
  );

  it.each([
    ['no token', {}, 'application/json'],
    ['a token that is not text', { token: 42 }, 'application/json'],
    ['a form post', { token: TOKEN }, 'application/x-www-form-urlencoded'],
  ])('treats %s as invalid', async (_, body, contentType) => {
    givenLink();
    expect((await post(checkInvitation, body, contentType)).data).toEqual({ state: 'invalid' });
  });
});

describe('submitFlight', () => {
  it('sends exactly the payload with the secret token, then marks the link used', async () => {
    givenLink();
    fake.sendToMrg.mockResolvedValue('sent');
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 200,
      data: { outcome: 'sent' },
    });
    expect(fake.sendToMrg).toHaveBeenCalledExactlyOnceWith(
      FLIGHT,
      'test-mrg-token',
      'Test Candidate',
    );
    expect(statusOfLink()).toBe('used');
  });

  it('sends nothing but the flight fields, whatever else the body holds', async () => {
    givenLink();
    fake.sendToMrg.mockResolvedValue('sent');
    await post(submitFlight, {
      token: TOKEN,
      flight: { ...FLIGHT, comments: '  ' },
      reservationId: 'res-2',
    });
    expect(fake.sendToMrg.mock.calls[0][0]).toEqual(FLIGHT);
  });

  it('only wakes MRG up when there is no flight, without using up a try', async () => {
    givenLink();
    const before = structuredClone([...fake.docs]);
    expect((await post(submitFlight, { token: TOKEN })).status).toBe(204);
    expect(fake.wakeMrg).toHaveBeenCalledOnce();
    expect(fake.sendToMrg).not.toHaveBeenCalled();
    expect([...fake.docs]).toEqual(before);

    expect((await post(submitFlight, { token: 'unknown' })).status).toBe(403);
    expect(fake.wakeMrg, 'never without a working link').toHaveBeenCalledOnce();
  });

  it('wakes MRG up at most once every 5 minutes, however often it is asked', async () => {
    givenLink();
    const start = Date.now() + 60 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const ask = () => post(submitFlight, { token: TOKEN });
    const replies = await Promise.all(Array.from({ length: 20 }, ask));
    expect(replies.every((reply) => reply.status === 204)).toBe(true);
    clock.mockReturnValue(start + 5 * 60_000 - 1);
    await ask();
    expect(fake.wakeMrg).toHaveBeenCalledOnce();
    clock.mockReturnValue(start + 5 * 60_000);
    await ask();
    expect(fake.wakeMrg).toHaveBeenCalledTimes(2);
  });

  it('refuses a flight with any other field, and never calls MRG', async () => {
    givenLink();
    const flight = { ...FLIGHT, reservationId: 'res-2' };
    expect(await post(submitFlight, { token: TOKEN, flight })).toEqual({
      status: 400,
      data: { errors: {} },
    });
    expect(fake.sendToMrg).not.toHaveBeenCalled();
    expect(statusOfLink()).toBe('active');
  });

  it.each(['not-accepted', 'not-sent', 'problem'])(
    'keeps the link active after %s, so the guest can try again',
    async (outcome) => {
      givenLink();
      fake.sendToMrg.mockResolvedValueOnce(outcome).mockResolvedValueOnce('sent');
      expect((await post(submitFlight, { token: TOKEN, flight: FLIGHT })).data).toEqual({
        outcome,
      });
      expect(statusOfLink()).toBe('active');

      expect((await post(submitFlight, { token: TOKEN, flight: FLIGHT })).data).toEqual({
        outcome: 'sent',
      });
      expect(statusOfLink()).toBe('used');
    },
  );

  it.each(BAD_LINKS)('never calls MRG for a link that is %s', async (_, setUp, state) => {
    setUp();
    const before = structuredClone([...fake.docs]);
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 403,
      data: { state },
    });
    expect(fake.sendToMrg).not.toHaveBeenCalled();
    expect([...fake.docs]).toEqual(before);
  });

  it('refuses a second send once the link is used', async () => {
    givenLink();
    fake.sendToMrg.mockResolvedValue('sent');
    await post(submitFlight, { token: TOKEN, flight: FLIGHT });
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 403,
      data: { state: 'used' },
    });
    expect(fake.sendToMrg).toHaveBeenCalledTimes(1);
  });

  it('sends once when the same link is submitted many times at the same moment', async () => {
    givenLink();
    fake.sendToMrg.mockImplementation(
      () => new Promise((done) => setTimeout(() => done('sent'), 20)),
    );
    const replies = await Promise.all(
      Array.from({ length: 8 }, () => post(submitFlight, { token: TOKEN, flight: FLIGHT })),
    );
    expect(fake.sendToMrg).toHaveBeenCalledOnce();
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(1);
    expect(replies.filter((reply) => reply.status === 409)).toEqual(
      Array(7).fill({ status: 409, data: { outcome: 'sending' } }),
    );
    expect(statusOfLink()).toBe('used');
  });

  it('stops calling MRG once the link has been tried 20 times', async () => {
    givenLink();
    fake.sendToMrg.mockResolvedValue('not-sent');
    for (let count = 0; count < 20; count++) {
      expect((await post(submitFlight, { token: TOKEN, flight: FLIGHT })).status).toBe(200);
    }
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 429,
      data: { outcome: 'limit' },
    });
    expect(fake.sendToMrg).toHaveBeenCalledTimes(20);
  });

  it('does not count details that fail the checks as a try', async () => {
    givenLink();
    await post(submitFlight, { token: TOKEN, flight: {} });
    expect(fake.docs.get(INVITATION_PATH)).not.toHaveProperty('attempts');
  });

  it('still reports a failed send when the link cannot be released', async () => {
    givenLink();
    fake.sendToMrg.mockResolvedValue('not-sent');
    fake.failUpdate = true;
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 200,
      data: { outcome: 'not-sent' },
    });
  });

  it.each([
    ['no token', { flight: FLIGHT }, 'application/json'],
    ['a form post', { token: TOKEN, flight: FLIGHT }, 'application/x-www-form-urlencoded'],
  ])('never calls MRG with %s', async (_, body, contentType) => {
    givenLink();
    expect(await post(submitFlight, body, contentType)).toEqual({
      status: 403,
      data: { state: 'invalid' },
    });
    expect(fake.sendToMrg).not.toHaveBeenCalled();
  });

  it('returns the field errors and never calls MRG for invalid details', async () => {
    givenLink();
    const reply = await post(submitFlight, { token: TOKEN, flight: { ...FLIGHT, numOfGuests: 0 } });
    expect(reply.status).toBe(400);
    expect(reply.data).toEqual({ errors: { numOfGuests: expect.any(String) } });
    expect(fake.sendToMrg).not.toHaveBeenCalled();
    expect(statusOfLink()).toBe('active');
  });

  it('says the details were sent when MRG has them but the link cannot be marked used', async () => {
    givenLink();
    fake.sendToMrg.mockResolvedValue('sent');
    fake.failUpdate = true;
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 200,
      data: { outcome: 'sent', linkClosed: false },
    });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('could not be marked used'), {
      reservationId: 'res-1',
      code: 14,
    });
  });

  it('never logs the link token, its hash, the MRG token or the guest details', async () => {
    givenLink();
    fake.sendToMrg.mockResolvedValue('sent');
    fake.failUpdate = true;
    await post(submitFlight, { token: TOKEN, flight: FLIGHT });
    const logged = JSON.stringify([
      vi.mocked(logger.info).mock.calls,
      vi.mocked(logger.error).mock.calls,
    ]);
    for (const secret of [TOKEN, hashToken(TOKEN), 'test-mrg-token', 'DL123', 'Jordan Rivera']) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe('generateMagicLink', () => {
  // ID tokens the mocked verifyIdToken accepts; anything else is treated as forged or expired.
  const ACCOUNTS: Record<string, string> = { 'id-tester': 'tester-1', 'id-other': 'someone-else' };
  const TESTER = 'Bearer id-tester';

  const givenTestReservation = (id: string, changes: Partial<Reservation> = {}) =>
    fake.docs.set(`reservations/${id}`, {
      name: `Guest ${id}`,
      userId: `user-${id}`,
      email: 'reviewer@example.test',
      arrivalDate: inDays(300),
      eligible: true,
      ...changes,
    });
  const invitations = () =>
    [...fake.docs].filter(([path]) => path.startsWith('invitations/')) as [string, Invitation][];
  const givenInvitations = (count: number, reservationId: string) => {
    for (let i = 0; i < count; i++) {
      fake.docs.set(`invitations/${reservationId}-${i}`, {
        reservationId,
        status: i % 2 ? 'used' : 'active',
        expiresAt: Timestamp.fromMillis(Date.now() + DAY_MS),
      });
    }
  };
  const generate = (authorization?: string, body: unknown = {}) =>
    post(generateMagicLink, body, 'application/json', authorization ? { authorization } : {});

  beforeEach(() => {
    process.env['TEST_RESERVATIONS'] = 'test-1,test-2';
    process.env['TESTER_UIDS'] = 'tester-1';
    fake.verifyIdToken.mockImplementation(async (idToken: string) => {
      if (!ACCOUNTS[idToken]) throw new Error('auth/argument-error');
      return { uid: ACCOUNTS[idToken] };
    });
    givenTestReservation('test-1');
    givenTestReservation('test-2');
  });

  it('gives a listed tester a new link; only its hash is stored', async () => {
    const reply = await generate(TESTER);
    expect(reply.status).toBe(200);
    const link = (reply.data as { link: string }).link;
    expect(link).toMatch(/^http:\/\/localhost:4300\/invite#[A-Za-z0-9_-]{43}$/);
    expect(fake.verifyIdToken).toHaveBeenCalledWith('id-tester', true);

    const token = link.split('#')[1];
    const [[path, invitation]] = invitations();
    expect(path).toBe(`invitations/${hashToken(token)}`);
    expect(['test-1', 'test-2']).toContain(invitation.reservationId);
    expect(invitation.status).toBe('active');
    expect(invitation.expiresAt.toMillis() - Date.now()).toBeGreaterThan(7 * DAY_MS - 60_000);
    expect(JSON.stringify([...fake.docs])).not.toContain(token);
  });

  it('gives every request its own link and changes no other', async () => {
    givenInvitations(1, 'test-1');
    const before = invitations()[0];
    const first = await generate(TESTER);
    const second = await generate(TESTER);
    expect(first.data).not.toEqual(second.data);
    expect(invitations()).toHaveLength(3);
    expect(invitations()).toContainEqual(before);
  });

  it.each([
    ['no Authorization header', undefined],
    ['a header that is not Bearer', 'Basic dGVzdGVyOnB3'],
    ['an empty Bearer token', 'Bearer '],
    ['a forged or expired ID token', 'Bearer forged'],
  ])('refuses %s with 401 and creates nothing', async (_, authorization) => {
    expect(await generate(authorization)).toEqual({
      status: 401,
      data: { error: 'sign-in-required' },
    });
    expect(invitations()).toHaveLength(0);
  });

  it('does not ask Firebase about a request with no ID token', async () => {
    await generate(undefined);
    expect(fake.verifyIdToken).not.toHaveBeenCalled();
  });

  it('refuses a signed-in account that is not in TESTER_UIDS with 403', async () => {
    expect(await generate('Bearer id-other')).toEqual({
      status: 403,
      data: { error: 'not-a-tester' },
    });
    expect(invitations()).toHaveLength(0);
  });

  it('refuses everyone with 403 when TESTER_UIDS is empty', async () => {
    process.env['TESTER_UIDS'] = '';
    expect((await generate(TESTER)).status).toBe(403);
    expect(invitations()).toHaveLength(0);
  });

  it('ignores anything the browser sends about the guest', async () => {
    givenTestReservation('res-1', { name: 'Not Listed' });
    const before = structuredClone([...fake.docs]);
    await generate(TESTER, { reservationId: 'res-1', name: 'X', email: 'x@example.test' });
    const [[, invitation]] = invitations();
    expect(['test-1', 'test-2']).toContain(invitation.reservationId);
    expect([...fake.docs].filter(([path]) => path.startsWith('reservations/'))).toEqual(
      before.filter(([path]) => path.startsWith('reservations/')),
    );
  });

  it('picks at random from the open reservations in TEST_RESERVATIONS only', async () => {
    process.env['TEST_RESERVATIONS'] = 'test-1, test-2, test-3, test-4';
    givenTestReservation('test-3', { eligible: false });
    givenTestReservation('test-4', { arrivalDate: inDays(-2) });
    const random = vi.spyOn(Math, 'random');
    random.mockReturnValue(0);
    await generate(TESTER);
    random.mockReturnValue(0.99);
    await generate(TESTER);
    expect(invitations().map(([, invitation]) => invitation.reservationId)).toEqual([
      'test-1',
      'test-2',
    ]);
  });

  it('has nothing to give when no listed reservation is open', async () => {
    givenTestReservation('test-1', { eligible: false });
    givenTestReservation('test-2', { arrivalDate: inDays(-2) });
    expect((await generate(TESTER)).data).toEqual({ state: 'unavailable' });
    expect(invitations()).toHaveLength(0);
  });

  it('stops at 500 invitations in total for the test reservations, used or not', async () => {
    givenInvitations(300, 'test-1');
    givenInvitations(199, 'test-2');
    givenInvitations(10, 'res-1'); // not a test reservation, so not counted
    expect((await generate(TESTER)).data).toHaveProperty('link');
    expect(await generate(TESTER)).toEqual({ status: 200, data: { state: 'unavailable' } });
    expect(invitations()).toHaveLength(510);
  });

  it('never logs the link or its token', async () => {
    const { link } = (await generate(TESTER)).data as { link: string };
    await generate('Bearer id-other');
    const logged = JSON.stringify([
      vi.mocked(logger.info).mock.calls,
      vi.mocked(logger.warn).mock.calls,
    ]);
    expect(logged).not.toContain(link.split('#')[1]);
    expect(logged).toContain('tester-1');
  });
});
