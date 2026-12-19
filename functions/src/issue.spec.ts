import { describe, expect, it } from 'vitest';
import { appUrlFor, emulatorFor, parseIssueArgs } from './issue';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const parse = (args: string) => parseIssueArgs(args.split(' '), NOW);
const BASE = '--project p --reservation res-2001';
// Names are one word here because parse() splits on spaces; the shell passes quoted names whole.
const GUEST = '--name Jordan';

describe('parseIssueArgs', () => {
  it('is a dry run unless --write is given', () => {
    expect(parse(BASE).write).toBe(false);
    expect(parse(`${BASE} --write`).write).toBe(true);
  });

  it('reuses an existing reservation when no details are given', () => {
    expect(parse(BASE)).toEqual({ project: 'p', reservationId: 'res-2001', write: false });
  });

  it('builds the reservation from the details, eligible by default', () => {
    expect(
      parse(`${BASE} ${GUEST} --email guest@example.com --arrival 2027-01-10`).details,
    ).toEqual({
      name: 'Jordan',
      userId: 'user-res-2001',
      email: 'guest@example.com',
      arrivalDate: '2027-01-10',
      eligible: true,
    });
  });

  it('accepts --not-eligible and --user', () => {
    const { details } = parse(
      `${BASE} ${GUEST} --email guest@example.com --arrival 2026-12-18 --not-eligible --user u-9`,
    );
    expect(details).toMatchObject({ eligible: false, userId: 'u-9', arrivalDate: '2026-12-18' });
  });

  it('takes an arrival date until that day is over everywhere, as links do', () => {
    const at = (time: string) => () =>
      parseIssueArgs(
        `${BASE} ${GUEST} --email g@x.io --arrival 2026-12-18`.split(' '),
        Date.parse(time),
      );
    expect(at('2026-12-19T11:59:00Z')).not.toThrow();
    expect(at('2026-12-19T12:00:00Z')).toThrow(/passed/);
  });

  it.each([
    ['no project', '--reservation res-2001', /--project/],
    ['no reservation', '--project p', /--reservation/],
    ['a reservation ID with a slash', '--project p --reservation res/2001', /--reservation/],
    ['details without a name', `${BASE} --email g@x.io --arrival 2027-01-10`, /--name/],
    ['a name that is too long', `${BASE} --name ${'x'.repeat(101)} --email g@x.io`, /--name/],
    ['details without an email', `${BASE} ${GUEST} --arrival 2027-01-10`, /--email/],
    ['--not-eligible without details', `${BASE} --not-eligible`, /--name/],
    ['a bad email', `${BASE} ${GUEST} --email guest --arrival 2027-01-10`, /--email/],
    [
      'a date that does not exist',
      `${BASE} ${GUEST} --email g@x.io --arrival 2027-02-30`,
      /--arrival/,
    ],
    ['a US-format date', `${BASE} ${GUEST} --email g@x.io --arrival 01/10/2027`, /--arrival/],
    ['a date that has passed', `${BASE} ${GUEST} --email g@x.io --arrival 2026-12-17`, /passed/],
    ['an unknown option', `${BASE} --yes`, /yes/],
    ['a stray word', `${BASE} oops`, /oops/],
  ])('refuses %s', (_, args, message) => {
    expect(() => parse(args)).toThrow(message);
  });
});

describe('emulatorFor', () => {
  it('always uses the emulator for a demo- project', () => {
    expect(emulatorFor('demo-reservation-arrivals', undefined)).toBe('127.0.0.1:8280');
    expect(emulatorFor('demo-reservation-arrivals', '127.0.0.1:9999')).toBe('127.0.0.1:9999');
  });

  it('uses production for a real project', () => {
    expect(emulatorFor('reservation-arrivals', undefined)).toBeUndefined();
  });

  it('refuses a real project while the emulator is in use', () => {
    expect(() => emulatorFor('reservation-arrivals', '127.0.0.1:8280')).toThrow(/refused/);
  });
});

describe('appUrlFor', () => {
  it('reads APP_URL from the .env file and drops a trailing slash', () => {
    expect(appUrlFor('real', '# comment\nAPP_URL=https://real.web.app/\n')).toBe(
      'https://real.web.app',
    );
  });

  it('refuses a missing file or a missing APP_URL', () => {
    expect(() => appUrlFor('real', undefined)).toThrow(/APP_URL is missing/);
    expect(() => appUrlFor('real', 'CANDIDATE_NAME=x\n')).toThrow(/APP_URL is missing/);
  });

  it.each(['http://real.web.app', 'https://localhost:4300', 'http://127.0.0.1:5200'])(
    'refuses %s for a real project',
    (url) => {
      expect(() => appUrlFor('real', `APP_URL=${url}`)).toThrow(/live https/);
    },
  );

  it('allows localhost for a demo- project', () => {
    expect(appUrlFor('demo-x', 'APP_URL=http://localhost:4300')).toBe('http://localhost:4300');
  });
});
