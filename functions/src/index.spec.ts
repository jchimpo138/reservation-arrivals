// The real handlers, with Firestore replaced by an in-memory stand-in, sendToChallenge by a mock
// and Firebase Auth's verifyIdToken by a mock, so nothing here can reach the challenge endpoint, a
// database or Google.
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { declaredParams } from 'firebase-functions/params';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BLANK_FLIGHT,
  checkinDateFor,
  hashToken,
  type Invitation,
  type Reservation,
} from './invitations';

const fake = vi.hoisted(() => ({
  docs: new Map<string, object>(),
  reads: 0,
  failUpdate: false,
  sendToChallenge: vi.fn(),
  wakeChallenge: vi.fn(),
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
        get: async () => {
          fake.reads += 1;
          return { id, data: () => fake.docs.get(path) };
        },
        update: (changes: object) => fake.docs.set(path, { ...fake.docs.get(path), ...changes }),
        create: async (data: object) => {
          if (fake.docs.has(path)) throw new Error('already exists');
          fake.docs.set(path, data);
        },
      };
    };
    const isDocId = (field: unknown) =>
      field instanceof FieldPath && field.isEqual(FieldPath.documentId());
    type QuerySpec = {
      collection: string;
      filters: { field: unknown; op: string; value: unknown }[];
      orderById: boolean;
      afterId?: string;
      limitCount?: number;
    };
    const queryOf = (spec: QuerySpec) => ({
      where: (field: unknown, op: string, value: unknown) =>
        queryOf({ ...spec, filters: [...spec.filters, { field, op, value }] }),
      orderBy: (field: unknown) =>
        queryOf({ ...spec, orderById: spec.orderById || isDocId(field) }),
      startAfter: (cursor: { id: string } | string) =>
        queryOf({ ...spec, afterId: typeof cursor === 'string' ? cursor : cursor.id }),
      limit: (n: number) => queryOf({ ...spec, limitCount: n }),
      select: () => queryOf(spec),
      get: async () => {
        let entries = [...fake.docs]
          .filter(([path]) => path.startsWith(`${spec.collection}/`))
          .map(([path, data]) => ({
            id: path.split('/')[1],
            data: data as Record<string, unknown>,
          }));
        for (const { field, op, value } of spec.filters) {
          entries = entries.filter(({ id, data }) => {
            const actual = isDocId(field) ? id : data[field as string];
            if (op === '==') return actual === value;
            if (op === '>=') return String(actual) >= String(value);
            if (op === '<') return String(actual) < String(value);
            if (op === 'in') return (value as unknown[]).includes(actual);
            throw new Error(`Unsupported filter op: ${op}`);
          });
        }
        if (spec.orderById) entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        if (spec.afterId !== undefined) entries = entries.filter(({ id }) => id > spec.afterId!);
        if (spec.limitCount !== undefined) entries = entries.slice(0, spec.limitCount);
        fake.reads += Math.max(1, entries.length);
        const docs = entries.map(({ id, data }) => ({
          id,
          data: () => data,
          get: (field: string) => data[field],
        }));
        return { docs, size: docs.length, empty: docs.length === 0 };
      },
    });
    let last: Promise<unknown> = Promise.resolve();
    return {
      // One at a time, as Firestore's locks make them behave for the same invitation.
      runTransaction: (work: (transaction: object) => Promise<unknown>) =>
        (last = last.then(() =>
          work({
            get: (ref: ReturnType<typeof doc>) => ref.get(),
            update: (ref: ReturnType<typeof doc>, changes: object) => ref.update(changes),
          }),
        )),
      // Applies every change at commit, or none of them with failUpdate.
      batch: () => {
        const changes: (() => void)[] = [];
        return {
          create: (ref: ReturnType<typeof doc>, data: object) =>
            changes.push(() => void ref.create(data)),
          update: (ref: ReturnType<typeof doc>, change: object) =>
            changes.push(() => ref.update(change)),
          commit: async () => {
            if (fake.failUpdate) throw Object.assign(new Error('unavailable'), { code: 14 });
            changes.forEach((apply) => apply());
          },
        };
      },
      collection: (collection: string) => ({
        doc: (id: string) => doc(collection, id),
        count: () => ({
          get: async () => {
            const count = [...fake.docs.keys()].filter((p) =>
              p.startsWith(`${collection}/`),
            ).length;
            fake.reads += 1;
            return { data: () => ({ count }) };
          },
        }),
        where: (field: unknown, op: string, value: unknown) =>
          queryOf({ collection, filters: [{ field, op, value }], orderById: false }),
        select: () => queryOf({ collection, filters: [], orderById: false }),
      }),
    };
  },
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ verifyIdToken: fake.verifyIdToken }),
}));
vi.mock('./challenge', () => ({
  sendToChallenge: fake.sendToChallenge,
  wakeChallenge: fake.wakeChallenge,
}));

import { checkInvitation, checkTesterAuth, generateMagicLink, submitFlight } from './index';

process.env['FLIGHT_API_TOKEN'] = 'test-api-token';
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
  fake.docs.set('customers/C-1001', { name: 'Jordan Rivera', email: 'guest1@example.test' });
  fake.docs.set('reservations/res-1', {
    customerId: 'C-1001',
    checkinDate: inDays(30),
    ...BLANK_FLIGHT,
    ...reservation,
  });
  fake.docs.set(INVITATION_PATH, {
    reservationId: 'res-1',
    status: 'active',
    expiresAt: Timestamp.fromMillis(Date.now() + DAY_MS),
    ...invitation,
  });
}

/** The confirmation number our server makes up; the challenge endpoint never gets it. */
const CONFIRMATION = expect.stringMatching(/^FL-[2-9A-HJKMNP-Z]{8}$/);

const statusOfLink = () => (fake.docs.get(INVITATION_PATH) as Invitation | undefined)?.status;

/** Calls a handler with an HTTP method and returns the reply's status and JSON body. */
async function send(
  handler: unknown,
  method: string,
  body: unknown = {},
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
  const req = { method, headers, body, is: (type: string) => type === contentType };
  await (handler as (req: unknown, res: unknown) => Promise<void>)(req, res);
  return reply;
}

/** Calls a handler with a POST and returns the reply's status and JSON body. */
async function post(
  handler: unknown,
  body: unknown,
  contentType = 'application/json',
  headers: Record<string, string> = {},
) {
  return send(handler, 'POST', body, contentType, headers);
}

// Every way a link can fail the check, with the state the guest is shown.
const BAD_LINKS: [string, () => void, string][] = [
  ['used', () => givenLink({ status: 'used' }), 'used'],
  ['expired', () => givenLink({ expiresAt: Timestamp.fromMillis(Date.now() - 1) }), 'expired'],
  ['for a guest whose flight was sent', () => givenLink({}, { flightNumber: 'DL1' }), 'used'],
  ['for a check-in day that is over', () => givenLink({}, { checkinDate: inDays(-2) }), 'closed'],
  ['unknown', () => undefined, 'invalid'],
];

beforeEach(() => {
  fake.docs.clear();
  fake.reads = 0;
  fake.failUpdate = false;
  fake.sendToChallenge.mockReset();
  fake.wakeChallenge.mockReset();
  fake.verifyIdToken.mockReset();
  delete process.env['TESTER_EMAILS'];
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
      data: { state: 'ok', name: 'Jordan Rivera', checkinDate: inDays(30) },
    });
    expect([...fake.docs]).toEqual(before);
  });

  it('can be repeated: opening the link again still works', async () => {
    givenLink();
    await post(checkInvitation, { token: TOKEN });
    expect((await post(checkInvitation, { token: TOKEN })).data).toEqual({
      state: 'ok',
      name: 'Jordan Rivera',
      checkinDate: inDays(30),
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
    fake.sendToChallenge.mockResolvedValue('sent');
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 200,
      data: { outcome: 'sent', reservationId: 'res-1', confirmationNumber: CONFIRMATION },
    });
    expect(fake.sendToChallenge).toHaveBeenCalledExactlyOnceWith(
      FLIGHT,
      'test-api-token',
      'Test Candidate',
    );
    expect(statusOfLink()).toBe('used');
    // The blanks in the reservation are filled in; the rest stays as it was.
    expect(fake.docs.get('reservations/res-1')).toEqual({
      customerId: 'C-1001',
      checkinDate: inDays(30),
      ...FLIGHT,
      comments: null,
      confirmationNumber: CONFIRMATION,
    });
  });

  it('sends nothing but the flight fields, whatever else the body holds', async () => {
    givenLink();
    fake.sendToChallenge.mockResolvedValue('sent');
    await post(submitFlight, {
      token: TOKEN,
      flight: { ...FLIGHT, comments: '  ' },
      reservationId: 'res-2',
    });
    expect(fake.sendToChallenge.mock.calls[0][0]).toEqual(FLIGHT);
  });

  it('shows the guest the confirmation number that was saved', async () => {
    givenLink();
    fake.sendToChallenge.mockResolvedValue('sent');
    const { data } = await post(submitFlight, { token: TOKEN, flight: FLIGHT });
    const { confirmationNumber } = fake.docs.get('reservations/res-1') as Reservation;
    expect(data).toMatchObject({ confirmationNumber });
  });

  it('only wakes the challenge endpoint up when there is no flight, without using up a try', async () => {
    givenLink();
    const before = structuredClone([...fake.docs]);
    expect((await post(submitFlight, { token: TOKEN })).status).toBe(204);
    expect(fake.wakeChallenge).toHaveBeenCalledOnce();
    expect(fake.sendToChallenge).not.toHaveBeenCalled();
    expect([...fake.docs]).toEqual(before);

    expect((await post(submitFlight, { token: 'unknown' })).status).toBe(403);
    expect(fake.wakeChallenge, 'never without a working link').toHaveBeenCalledOnce();
  });

  it('wakes the challenge endpoint up at most once every 5 minutes, however often it is asked', async () => {
    givenLink();
    const start = Date.now() + 60 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const ask = () => post(submitFlight, { token: TOKEN });
    const replies = await Promise.all(Array.from({ length: 20 }, ask));
    expect(replies.every((reply) => reply.status === 204)).toBe(true);
    clock.mockReturnValue(start + 5 * 60_000 - 1);
    await ask();
    expect(fake.wakeChallenge).toHaveBeenCalledOnce();
    clock.mockReturnValue(start + 5 * 60_000);
    await ask();
    expect(fake.wakeChallenge).toHaveBeenCalledTimes(2);
  });

  it('refuses a flight with any other field, and never calls the challenge endpoint', async () => {
    givenLink();
    const flight = { ...FLIGHT, reservationId: 'res-2' };
    expect(await post(submitFlight, { token: TOKEN, flight })).toEqual({
      status: 400,
      data: { errors: {} },
    });
    expect(fake.sendToChallenge).not.toHaveBeenCalled();
    expect(statusOfLink()).toBe('active');
  });

  it.each(['not-accepted', 'not-sent', 'problem'])(
    'keeps the link active after %s, so the guest can try again',
    async (outcome) => {
      givenLink();
      fake.sendToChallenge.mockResolvedValueOnce(outcome).mockResolvedValueOnce('sent');
      expect((await post(submitFlight, { token: TOKEN, flight: FLIGHT })).data).toEqual({
        outcome,
      });
      expect(statusOfLink()).toBe('active');
      expect(fake.docs.get('reservations/res-1'), 'still blank').toMatchObject(BLANK_FLIGHT);

      expect((await post(submitFlight, { token: TOKEN, flight: FLIGHT })).data).toEqual({
        outcome: 'sent',
        reservationId: 'res-1',
        confirmationNumber: CONFIRMATION,
      });
      expect(statusOfLink()).toBe('used');
    },
  );

  it.each(BAD_LINKS)(
    'never calls the challenge endpoint for a link that is %s',
    async (_, setUp, state) => {
      setUp();
      const before = structuredClone([...fake.docs]);
      expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
        status: 403,
        data: { state },
      });
      expect(fake.sendToChallenge).not.toHaveBeenCalled();
      expect([...fake.docs]).toEqual(before);
    },
  );

  it('refuses a second send once the link is used', async () => {
    givenLink();
    fake.sendToChallenge.mockResolvedValue('sent');
    await post(submitFlight, { token: TOKEN, flight: FLIGHT });
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 403,
      data: { state: 'used' },
    });
    expect(fake.sendToChallenge).toHaveBeenCalledTimes(1);
  });

  it('sends once when the same link is submitted many times at the same moment', async () => {
    givenLink();
    fake.sendToChallenge.mockImplementation(
      () => new Promise((done) => setTimeout(() => done('sent'), 20)),
    );
    const replies = await Promise.all(
      Array.from({ length: 8 }, () => post(submitFlight, { token: TOKEN, flight: FLIGHT })),
    );
    expect(fake.sendToChallenge).toHaveBeenCalledOnce();
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(1);
    expect(replies.filter((reply) => reply.status === 409)).toEqual(
      Array(7).fill({ status: 409, data: { outcome: 'sending' } }),
    );
    expect(statusOfLink()).toBe('used');
  });

  it('stops calling the challenge endpoint once the link has been tried 20 times', async () => {
    givenLink();
    fake.sendToChallenge.mockResolvedValue('not-sent');
    for (let count = 0; count < 20; count++) {
      expect((await post(submitFlight, { token: TOKEN, flight: FLIGHT })).status).toBe(200);
    }
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 429,
      data: { outcome: 'limit' },
    });
    expect(fake.sendToChallenge).toHaveBeenCalledTimes(20);
  });

  it('does not count details that fail the checks as a try', async () => {
    givenLink();
    await post(submitFlight, { token: TOKEN, flight: {} });
    expect(fake.docs.get(INVITATION_PATH)).not.toHaveProperty('attempts');
  });

  it('still reports a failed send when the link cannot be released', async () => {
    givenLink();
    fake.sendToChallenge.mockResolvedValue('not-sent');
    fake.failUpdate = true;
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 200,
      data: { outcome: 'not-sent' },
    });
  });

  it.each([
    ['no token', { flight: FLIGHT }, 'application/json'],
    ['a form post', { token: TOKEN, flight: FLIGHT }, 'application/x-www-form-urlencoded'],
  ])('never calls the challenge endpoint with %s', async (_, body, contentType) => {
    givenLink();
    expect(await post(submitFlight, body, contentType)).toEqual({
      status: 403,
      data: { state: 'invalid' },
    });
    expect(fake.sendToChallenge).not.toHaveBeenCalled();
  });

  it('returns the field errors and never calls the challenge endpoint for invalid details', async () => {
    givenLink();
    const reply = await post(submitFlight, { token: TOKEN, flight: { ...FLIGHT, numOfGuests: 0 } });
    expect(reply.status).toBe(400);
    expect(reply.data).toEqual({ errors: { numOfGuests: expect.any(String) } });
    expect(fake.sendToChallenge).not.toHaveBeenCalled();
    expect(statusOfLink()).toBe('active');
  });

  it('never sends text that Firestore cannot save, which would leave the link open', async () => {
    givenLink();
    const flight = { ...FLIGHT, comments: '\ud800' };
    expect((await post(submitFlight, { token: TOKEN, flight })).status).toBe(400);
    expect(fake.sendToChallenge).not.toHaveBeenCalled();
    expect(fake.docs.get(INVITATION_PATH)).not.toHaveProperty('attempts');
  });

  it('says the details were sent when the challenge endpoint has them but saving that fails', async () => {
    givenLink();
    fake.sendToChallenge.mockResolvedValue('sent');
    fake.failUpdate = true;
    expect(await post(submitFlight, { token: TOKEN, flight: FLIGHT })).toEqual({
      status: 200,
      data: { outcome: 'sent', reservationId: 'res-1', linkClosed: false },
    });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('could not be saved'), {
      reservationId: 'res-1',
      code: 14,
    });
  });

  it('never logs the link token, its hash, the API token or the guest details', async () => {
    givenLink();
    fake.sendToChallenge.mockResolvedValue('sent');
    fake.failUpdate = true;
    await post(submitFlight, { token: TOKEN, flight: FLIGHT });
    const logged = JSON.stringify([
      vi.mocked(logger.info).mock.calls,
      vi.mocked(logger.error).mock.calls,
    ]);
    for (const secret of [TOKEN, hashToken(TOKEN), 'test-api-token', 'DL123', 'Jordan Rivera']) {
      expect(logged).not.toContain(secret);
    }
  });

  it('logs the reason on 403 and invalid field names on 400 without logging values or tokens', async () => {
    givenLink({ status: 'used' });
    await post(submitFlight, { token: TOKEN, flight: FLIGHT });
    expect(logger.info).toHaveBeenCalledWith('Flight submission rejected', {
      state: 'used',
      reservationId: 'res-1',
    });

    givenLink();
    await post(submitFlight, {
      token: TOKEN,
      flight: { ...FLIGHT, numOfGuests: 0, comments: 'Private note' },
    });
    expect(logger.info).toHaveBeenCalledWith('Flight submission invalid', {
      reservationId: 'res-1',
      fields: ['numOfGuests'],
    });
    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain('Private note');
  });
});

describe('generateMagicLink', () => {
  // ID tokens the mocked verifyIdToken accepts; anything else is treated as forged or expired.
  const ACCOUNTS: Record<string, string> = { 'id-tester': 'tester-1', 'id-other': 'someone-else' };
  const TESTER = 'Bearer id-tester';

  const givenTestReservation = (id: string, changes: Partial<Reservation> = {}) =>
    fake.docs.set(`reservations/${id}`, {
      customerId: `C-${id}`,
      checkinDate: inDays(300),
      ...BLANK_FLIGHT,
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
    expect(link).toMatch(/^http:\/\/localhost:4300\/flight#[A-Za-z0-9_-]{43}$/);
    expect(fake.verifyIdToken).toHaveBeenCalledWith('id-tester', true);

    const token = link.split('#')[1];
    const [[path, invitation]] = invitations();
    expect(path).toBe(`invitations/${hashToken(token)}`);
    expect(['test-1', 'test-2']).toContain(invitation.reservationId);
    expect(invitation.status).toBe('active');
    expect(invitation.expiresAt.toMillis() - Date.now()).toBeGreaterThan(8 * DAY_MS - 60_000);
    expect(JSON.stringify([...fake.docs])).not.toContain(token);
  });

  it('shows the tester the record the link is for, as the database holds it', async () => {
    givenTestReservation('test-1', { flightNumber: 'DL1' });
    fake.docs.set('customers/C-test-2', { name: 'Casey Morales', email: 'casey@example.test' });
    expect((await generate(TESTER)).data).toMatchObject({
      record: {
        reservationId: 'test-2',
        checkinDate: checkinDateFor(),
        customerId: 'C-test-2',
        name: 'Casey Morales',
        email: 'casey@example.test',
      },
    });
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
    givenTestReservation('test-1', { flightNumber: 'DL1' });
    const before = structuredClone(fake.docs.get('reservations/test-1'));
    await generate(TESTER, { reservationId: 'test-1', checkinDate: '2030-01-01' });
    expect(invitations()[0][1].reservationId).toBe('test-2');
    expect(fake.docs.get('reservations/test-1')).toEqual(before);
  });

  it('moves check-in to a week away, and changes nothing else in the reservation', async () => {
    givenTestReservation('test-1', { flightNumber: 'DL1' });
    const before = structuredClone(fake.docs.get('reservations/test-2'));
    await generate(TESTER);
    expect(fake.docs.get('reservations/test-2')).toEqual({
      ...before,
      checkinDate: checkinDateFor(),
    });
  });

  it('picks a guest with a blank flight, and one without a link while there are any', async () => {
    givenTestReservation('test-3', { flightNumber: 'DL1' });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await generate(TESTER);
    await generate(TESTER);
    await generate(TESTER);
    expect(invitations().map(([, invitation]) => invitation.reservationId)).toEqual([
      'test-1',
      'test-2',
      'test-1',
    ]);
  });

  it('has nothing to give when every guest has sent a flight', async () => {
    givenTestReservation('test-1', { flightNumber: 'DL1' });
    givenTestReservation('test-2', { flightNumber: 'DL2' });
    expect((await generate(TESTER)).data).toEqual({ state: 'unavailable' });
    expect(invitations()).toHaveLength(0);
  });

  it('stops at 500 invitations in total, used or not', async () => {
    givenInvitations(300, 'test-1');
    givenInvitations(199, 'test-2');
    expect((await generate(TESTER)).data).toHaveProperty('link');
    fake.reads = 0;
    expect(await generate(TESTER)).toEqual({ status: 200, data: { state: 'unavailable' } });
    expect(invitations()).toHaveLength(500);
    // Only the aggregation count ran; no reservations were read.
    expect(fake.reads).toBe(1);
  });

  it('wraps around the cursor when all reservations are before it', async () => {
    fake.docs.clear();
    givenTestReservation('MR-41000000');
    givenTestReservation('MR-42000000');
    // Cursor near MR-89999999 is past every reservation, so scanRange('>=') is empty and wraps.
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    await generate(TESTER);
    expect(invitations()[0][1].reservationId).toBe('MR-41000000');
  });

  it('prefers an uninvited reservation globally, even past the first page and across wrap-around', async () => {
    fake.docs.clear();
    // 1 reservation before the cursor (uninvited), 6 reservations at/after the cursor (all invited).
    givenTestReservation('MR-41000000');
    const after = [
      'MR-65000001',
      'MR-65000002',
      'MR-65000003',
      'MR-65000004',
      'MR-65000005',
      'MR-65000006',
    ];
    for (const id of after) {
      givenTestReservation(id);
      givenInvitations(1, id);
    }
    // Cursor is MR-65000000: page 1 has 5 invited, page 2 has 1 invited, wrap-around finds MR-41000000.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const reply = await generate(TESTER);
    expect((reply.data as { record: { reservationId: string } }).record.reservationId).toBe(
      'MR-41000000',
    );
  });

  it('falls back to an already-invited open reservation only when every open one has a link', async () => {
    fake.docs.clear();
    givenTestReservation('MR-41000000');
    givenTestReservation('MR-70000000');
    givenInvitations(1, 'MR-41000000');
    givenInvitations(1, 'MR-70000000');
    // Cursor MR-65000000 starts at MR-70000000, scans wrap-around MR-41000000, then falls back to MR-70000000.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const reply = await generate(TESTER);
    expect((reply.data as { record: { reservationId: string } }).record.reservationId).toBe(
      'MR-70000000',
    );
  });

  it('returns unavailable when there are no reservations at all', async () => {
    fake.docs.clear();
    expect(await generate(TESTER)).toEqual({ status: 200, data: { state: 'unavailable' } });
    expect(invitations()).toHaveLength(0);
  });

  it('reads only a small bounded number of documents even with 500 reservations', async () => {
    fake.docs.clear();
    for (let i = 0; i < 500; i++) {
      givenTestReservation(`MR-${40_000_000 + i * 100_000}`);
    }
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    fake.reads = 0;
    const reply = await generate(TESTER);
    expect(reply.status).toBe(200);
    expect(reply.data).toHaveProperty('link');
    // 1 count + 5 reservation page + 1 empty invite check + 1 customer lookup = 8 reads (no readback).
    expect(fake.reads).toBeLessThanOrEqual(10);
  });

  it('skips 495 completed reservations and reads only blank-flight candidates', async () => {
    fake.docs.clear();
    const blankIndexes = new Set([10, 120, 260, 380, 490]);
    for (let i = 0; i < 500; i++) {
      givenTestReservation(
        `MR-${40_000_000 + i * 100_000}`,
        blankIndexes.has(i) ? {} : { flightNumber: 'DL123' },
      );
    }
    // Cursor MR-65000000 sits at i=250, so blank reservations at i=260,380,490 are >= cursor
    // and i=10,120 are < cursor.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    fake.reads = 0;
    const reply = await generate(TESTER);
    expect(reply.status).toBe(200);
    const { reservationId } = (reply.data as { record: { reservationId: string } }).record;
    expect(reservationId).toBe('MR-66000000');
    expect((fake.docs.get(`reservations/${reservationId}`) as Reservation).flightNumber).toBeNull();
    // 1 count + 3 matching blank docs (>= cursor) + 1 empty invite check + 1 customer = 6 reads.
    expect(fake.reads).toBeLessThanOrEqual(8);
  });

  it('falls back to an invited blank reservation when completed reservations are mixed throughout, without reading completed ones', async () => {
    fake.docs.clear();
    const blankIds = ['MR-42000000', 'MR-55000000', 'MR-68000000', 'MR-82000000'];
    const blankSet = new Set(blankIds);
    for (let i = 0; i < 200; i++) {
      const id = `MR-${40_000_000 + i * 250_000}`;
      if (blankSet.has(id)) continue;
      givenTestReservation(id, { flightNumber: 'DL456' });
    }
    for (const id of blankIds) {
      givenTestReservation(id);
      givenInvitations(1, id);
    }
    // Cursor MR-65000000: >= cursor has MR-68000000, MR-82000000 (both invited);
    // wraps to < cursor with MR-42000000, MR-55000000 (both invited); falls back to MR-68000000.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    fake.reads = 0;
    const reply = await generate(TESTER);
    expect(reply.status).toBe(200);
    const { reservationId } = (reply.data as { record: { reservationId: string } }).record;
    expect(reservationId).toBe('MR-68000000');
    expect((fake.docs.get(`reservations/${reservationId}`) as Reservation).flightNumber).toBeNull();
    // 1 count + (2 blank docs + 2 invite hits) + (2 blank docs + 2 invite hits) + 1 customer = 10 reads.
    // Completed reservations (~200) were never fetched.
    expect(fake.reads).toBeLessThanOrEqual(12);
  });

  it('never logs the link, its token, or sensitive identity details', async () => {
    const { link } = (await generate(TESTER)).data as { link: string };
    await generate('Bearer id-other');
    const logged = JSON.stringify([
      vi.mocked(logger.info).mock.calls,
      vi.mocked(logger.warn).mock.calls,
      vi.mocked(logger.error).mock.calls,
    ]);
    expect(logged).toContain('Magic link created');
    expect(logged).toContain('Magic link refused: account is not a tester');
    for (const secret of [
      link.split('#')[1],
      'tester-1',
      'someone-else',
      'id-tester',
      'id-other',
    ]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('authorizes an approved verified Google tester and still enforces authorization independently', async () => {
    process.env['TESTER_EMAILS'] = 'approved.google@example.test';
    fake.verifyIdToken.mockImplementation(async (idToken: string) => {
      if (idToken === 'google-ok') {
        return {
          uid: 'google-uid-1',
          email: 'Approved.Google@Example.Test',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        };
      }
      if (idToken === 'google-denied') {
        return {
          uid: 'google-uid-2',
          email: 'other@example.test',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        };
      }
      throw new Error('auth/id-token-revoked');
    });

    const allowed = await generate('Bearer google-ok');
    expect(allowed.status).toBe(200);
    expect(allowed.data).toHaveProperty('link');
    expect(fake.verifyIdToken).toHaveBeenCalledWith('google-ok', true);

    fake.reads = 0;
    const denied = await generate('Bearer google-denied');
    expect(denied).toEqual({ status: 403, data: { error: 'not-a-tester' } });
    expect(fake.reads).toBe(0);
    expect(invitations()).toHaveLength(1);

    const revoked = await generate('Bearer revoked-token');
    expect(revoked).toEqual({ status: 401, data: { error: 'sign-in-required' } });
    expect(invitations()).toHaveLength(1);
  });

  it('keeps existing UID authorization working when TESTER_EMAILS is missing or fails to load', async () => {
    const testerEmailsParam = declaredParams.find((p) => p.name === 'TESTER_EMAILS');
    expect(testerEmailsParam).toBeDefined();
    vi.spyOn(testerEmailsParam!, 'value').mockImplementation(() => {
      throw new Error('secret-store-unavailable');
    });

    const reply = await generate(TESTER);
    expect(reply.status).toBe(200);
    expect(reply.data).toHaveProperty('link');
  });

  it('rejects non-POST requests with 405', async () => {
    const reply = await send(generateMagicLink, 'GET', {}, 'application/json', {
      authorization: TESTER,
    });
    expect(reply.status).toBe(405);
    expect(fake.verifyIdToken).not.toHaveBeenCalled();
    expect(invitations()).toHaveLength(0);
  });
});

describe('checkTesterAuth', () => {
  const check = (authorization?: string, body: unknown = {}) =>
    post(checkTesterAuth, body, 'application/json', authorization ? { authorization } : {});

  const secretBindings = (fn: unknown) => {
    const vars = (
      fn as {
        __endpoint?: { secretEnvironmentVariables?: unknown };
      }
    ).__endpoint?.secretEnvironmentVariables;
    return Array.isArray(vars) ? vars.map((s: { key: string }) => s.key) : [];
  };

  const givenToken = (token: Record<string, unknown>) => {
    fake.verifyIdToken.mockResolvedValueOnce(token);
  };

  beforeEach(() => {
    process.env['TESTER_UIDS'] = 'owner-uid, shared-tester-uid';
    process.env['TESTER_EMAILS'] = 'approved@example.test, second@example.test';
  });

  describe('secret bindings', () => {
    it('binds TESTER_EMAILS only to checkTesterAuth and generateMagicLink', () => {
      expect(secretBindings(checkTesterAuth)).toEqual(['TESTER_EMAILS']);
      expect(secretBindings(generateMagicLink)).toEqual(['TESTER_EMAILS']);
      expect(secretBindings(checkInvitation)).toEqual([]);
      expect(secretBindings(submitFlight)).toEqual(['FLIGHT_API_TOKEN']);
    });
  });

  describe('existing UID authorization', () => {
    it('authorizes the existing owner UID', async () => {
      givenToken({
        uid: 'owner-uid',
        email: 'owner@example.test',
        email_verified: true,
        firebase: { sign_in_provider: 'password' },
      });
      const reply = await check('Bearer id-owner');
      expect(reply).toEqual({ status: 200, data: { authorized: true } });
      expect(Object.keys(reply.data as object)).toEqual(['authorized']);
      expect(fake.verifyIdToken).toHaveBeenCalledWith('id-owner', true);
    });

    it('authorizes the existing shared tester UID', async () => {
      givenToken({
        uid: 'shared-tester-uid',
        email: 'tester@example.org',
        email_verified: false,
        firebase: { sign_in_provider: 'password' },
      });
      expect(await check('Bearer id-shared')).toEqual({
        status: 200,
        data: { authorized: true },
      });
    });

    it('authorizes listed UIDs without the TESTER_EMAILS secret', async () => {
      delete process.env['TESTER_EMAILS'];
      givenToken({ uid: 'owner-uid', firebase: { sign_in_provider: 'password' } });
      expect(await check('Bearer id-owner')).toEqual({
        status: 200,
        data: { authorized: true },
      });
    });

    it('supports existing UID-only token fixtures', async () => {
      givenToken({ uid: 'shared-tester-uid' });
      expect(await check('Bearer id-uid-only')).toEqual({
        status: 200,
        data: { authorized: true },
      });
    });

    it.each([
      ['password', { uid: 'owner-uid', firebase: { sign_in_provider: 'password' } }],
      [
        'unapproved google email',
        {
          uid: 'owner-uid',
          email: 'unlisted@example.test',
          email_verified: false,
          firebase: { sign_in_provider: 'google.com' },
        },
      ],
      ['custom provider', { uid: 'shared-tester-uid', firebase: { sign_in_provider: 'custom' } }],
      ['missing firebase claim', { uid: 'owner-uid' }],
    ])('remains provider-agnostic for listed UIDs (%s)', async (_, token) => {
      delete process.env['TESTER_EMAILS'];
      givenToken(token);
      expect(await check('Bearer id-provider-test')).toEqual({
        status: 200,
        data: { authorized: true },
      });
    });
  });

  describe('Google authorization', () => {
    it('authorizes an approved Google email with email_verified: true', async () => {
      givenToken({
        uid: 'google-user-1',
        email: 'approved@example.test',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      expect(await check('Bearer id-google')).toEqual({
        status: 200,
        data: { authorized: true },
      });
    });

    it('matches emails case-insensitively', async () => {
      process.env['TESTER_EMAILS'] = 'Approved@Example.TEST';
      givenToken({
        uid: 'google-user-2',
        email: 'APPROVED@EXAMPLE.test',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      expect(await check('Bearer id-google-case')).toEqual({
        status: 200,
        data: { authorized: true },
      });
    });

    it('normalizes leading and trailing whitespace in both secret and token emails', async () => {
      process.env['TESTER_EMAILS'] = '  approved@example.test  ,  second@example.test  ';
      givenToken({
        uid: 'google-user-3',
        email: '  second@example.test \t ',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      expect(await check('Bearer id-google-ws')).toEqual({
        status: 200,
        data: { authorized: true },
      });
    });

    it('denies an unapproved Google email', async () => {
      givenToken({
        uid: 'google-user-4',
        email: 'unapproved@example.test',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      expect(await check('Bearer id-google-unapproved')).toEqual({
        status: 403,
        data: { error: 'not-a-tester' },
      });
    });

    it.each([
      ['email_verified is false', { email_verified: false }],
      ['email_verified is missing', {}],
      ['email_verified is a truthy string', { email_verified: 'true' }],
    ])('denies an unverified Google email when %s', async (_, extra) => {
      givenToken({
        uid: 'google-user-5',
        email: 'approved@example.test',
        firebase: { sign_in_provider: 'google.com' },
        ...extra,
      });
      expect(await check('Bearer id-google-unverified')).toEqual({
        status: 403,
        data: { error: 'not-a-tester' },
      });
    });

    it.each([
      ['email is omitted', {}],
      ['email is empty', { email: '' }],
      ['email is whitespace only', { email: '   ' }],
    ])('denies when %s', async (_, extra) => {
      givenToken({
        uid: 'google-user-6',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
        ...extra,
      });
      expect(await check('Bearer id-google-no-email')).toEqual({
        status: 403,
        data: { error: 'not-a-tester' },
      });
    });

    it.each([
      ['firebase claim is missing', {}],
      ['sign_in_provider is missing', { firebase: {} }],
    ])('denies when %s', async (_, extra) => {
      givenToken({
        uid: 'google-user-7',
        email: 'approved@example.test',
        email_verified: true,
        ...extra,
      });
      expect(await check('Bearer id-no-provider')).toEqual({
        status: 403,
        data: { error: 'not-a-tester' },
      });
    });

    it.each(['password', 'apple.com', 'microsoft.com', 'github.com', 'custom', 'GOOGLE.COM'])(
      'denies non-Google provider %s even with an allowlisted verified email',
      async (provider) => {
        givenToken({
          uid: 'non-google-user',
          email: 'approved@example.test',
          email_verified: true,
          firebase: { sign_in_provider: provider },
        });
        expect(await check('Bearer id-non-google')).toEqual({
          status: 403,
          data: { error: 'not-a-tester' },
        });
      },
    );

    it.each([
      'other@example.test',
      'not-approved@example.test',
      'approved@example.test.evil.test',
      'approved+alias@example.test',
      'approved@example.tes',
      'pproved@example.test',
    ])('denies similar or partially matching email %s', async (email) => {
      givenToken({
        uid: 'google-similar',
        email,
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      expect(await check('Bearer id-google-similar')).toEqual({
        status: 403,
        data: { error: 'not-a-tester' },
      });
    });

    it('cannot bypass the allowlist via request body, domain entry, or alternate identity claims', async () => {
      process.env['TESTER_EMAILS'] = '@example.test, example.test, approved@example.test';
      givenToken({
        uid: 'google-bypass',
        email: 'someone@example.test',
        email_verified: true,
        firebase: {
          sign_in_provider: 'google.com',
          identities: { email: ['approved@example.test'] },
        },
      });
      expect(
        await check('Bearer id-google-bypass', {
          email: 'approved@example.test',
          uid: 'owner-uid',
        }),
      ).toEqual({
        status: 403,
        data: { error: 'not-a-tester' },
      });
    });
  });

  describe('secret failure behavior', () => {
    it.each(['', '   ', ' , , '])(
      'denies Google authorization when TESTER_EMAILS is empty or whitespace (%j)',
      async (value) => {
        process.env['TESTER_EMAILS'] = value;
        givenToken({
          uid: 'google-empty-secret',
          email: 'approved@example.test',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        expect(await check('Bearer id-google')).toEqual({
          status: 403,
          data: { error: 'not-a-tester' },
        });
      },
    );

    it('denies Google authorization when TESTER_EMAILS is missing', async () => {
      delete process.env['TESTER_EMAILS'];
      givenToken({
        uid: 'google-missing-secret',
        email: 'approved@example.test',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      expect(await check('Bearer id-google')).toEqual({
        status: 403,
        data: { error: 'not-a-tester' },
      });
    });

    it('denies Google authorization when reading TESTER_EMAILS throws', async () => {
      const testerEmailsParam = declaredParams.find((p) => p.name === 'TESTER_EMAILS');
      expect(testerEmailsParam).toBeDefined();
      vi.spyOn(testerEmailsParam!, 'value').mockImplementation(() => {
        throw new Error('secret-manager-unavailable');
      });
      givenToken({
        uid: 'google-secret-error',
        email: 'approved@example.test',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      expect(await check('Bearer id-google')).toEqual({
        status: 403,
        data: { error: 'not-a-tester' },
      });
    });

    it('does not break existing UID authorization when reading TESTER_EMAILS throws', async () => {
      const testerEmailsParam = declaredParams.find((p) => p.name === 'TESTER_EMAILS');
      expect(testerEmailsParam).toBeDefined();
      const valueSpy = vi.spyOn(testerEmailsParam!, 'value').mockImplementation(() => {
        throw new Error('secret-manager-unavailable');
      });
      givenToken({
        uid: 'owner-uid',
        firebase: { sign_in_provider: 'password' },
      });
      expect(await check('Bearer id-owner')).toEqual({
        status: 200,
        data: { authorized: true },
      });
      expect(valueSpy).not.toHaveBeenCalled();
    });
  });

  describe('endpoint contract and privacy', () => {
    it('does not read or modify Firestore on authorized or unauthorized requests', async () => {
      givenLink();
      const before = structuredClone([...fake.docs]);

      givenToken({
        uid: 'google-user-1',
        email: 'approved@example.test',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      expect(await check('Bearer id-ok')).toEqual({ status: 200, data: { authorized: true } });

      givenToken({
        uid: 'google-user-2',
        email: 'unapproved@example.test',
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      expect(await check('Bearer id-denied')).toEqual({
        status: 403,
        data: { error: 'not-a-tester' },
      });

      expect(fake.reads).toBe(0);
      expect([...fake.docs]).toEqual(before);
    });

    it.each([
      ['missing Authorization header', undefined],
      ['non-Bearer Authorization header', 'Basic dGVzdGVyOnB3'],
      ['empty Bearer token', 'Bearer '],
    ])('returns 401 without calling verifyIdToken for %s', async (_, authorization) => {
      expect(await check(authorization)).toEqual({
        status: 401,
        data: { error: 'sign-in-required' },
      });
      expect(fake.verifyIdToken).not.toHaveBeenCalled();
    });

    it.each([
      ['invalid token', new Error('auth/argument-error')],
      ['revoked token', new Error('auth/id-token-revoked')],
    ])('returns 401 for %s and checks revocation', async (_, err) => {
      fake.verifyIdToken.mockRejectedValueOnce(err);
      expect(await check('Bearer bad-or-revoked')).toEqual({
        status: 401,
        data: { error: 'sign-in-required' },
      });
      expect(fake.verifyIdToken).toHaveBeenCalledWith('bad-or-revoked', true);
    });

    it.each(['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])(
      'returns 405 for %s requests',
      async (method) => {
        const reply = await send(checkTesterAuth, method, {}, 'application/json', {
          authorization: 'Bearer id-owner',
        });
        expect(reply.status).toBe(405);
        expect(reply.data).toBeUndefined();
        expect(fake.verifyIdToken).not.toHaveBeenCalled();
      },
    );

    it('does not disclose identity or allowlist details in unauthorized responses or logs', async () => {
      process.env['TESTER_EMAILS'] = 'secret-allowlisted@example.test';
      const secretToken = 'raw-id-token-value-123';
      const deniedEmail = 'denied.person@example.test';
      const deniedUid = 'denied-user-uid-456';

      givenToken({
        uid: deniedUid,
        email: deniedEmail,
        email_verified: true,
        firebase: { sign_in_provider: 'google.com' },
      });
      const forbiddenReply = await check(`Bearer ${secretToken}`);
      expect(forbiddenReply).toEqual({ status: 403, data: { error: 'not-a-tester' } });

      fake.verifyIdToken.mockRejectedValueOnce(new Error('auth/id-token-revoked'));
      const unauthReply = await check(`Bearer ${secretToken}`);
      expect(unauthReply).toEqual({ status: 401, data: { error: 'sign-in-required' } });

      givenToken({
        uid: 'owner-uid',
        email: 'owner@example.test',
        email_verified: true,
        firebase: { sign_in_provider: 'password' },
      });
      const okReply = await check('Bearer ok-token-789');
      expect(okReply).toEqual({ status: 200, data: { authorized: true } });

      const serialized = JSON.stringify({
        forbiddenReply,
        unauthReply,
        okReply,
        info: vi.mocked(logger.info).mock.calls,
        warn: vi.mocked(logger.warn).mock.calls,
        error: vi.mocked(logger.error).mock.calls,
      });

      for (const sensitive of [
        secretToken,
        'ok-token-789',
        deniedEmail,
        deniedUid,
        'owner-uid',
        'owner@example.test',
        'secret-allowlisted@example.test',
        'google.com',
        'password',
      ]) {
        expect(serialized).not.toContain(sensitive);
      }
    });
  });
});
