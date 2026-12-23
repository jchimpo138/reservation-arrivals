import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { logger } from 'firebase-functions';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FlightInfoPayload } from '../../shared/flight-validation';
import {
  CHALLENGE_URL,
  challengeUrl,
  outcomeOf,
  sendToChallenge,
  wakeChallenge,
} from './challenge';

describe('outcomeOf', () => {
  it.each([
    [200, 'true', 'sent'],
    [200, ' true\n', 'sent'],
    [200, 'false', 'problem'],
    [200, '', 'problem'],
    [200, 'TRUE', 'problem'],
    [200, '{"ok":true}', 'problem'],
    [201, 'true', 'problem'],
    [204, '', 'problem'],
    [301, '', 'problem'],
    [302, '', 'problem'],
    [400, '<html>Bad Request</html>', 'not-sent'],
    [401, '', 'not-sent'],
    [403, '', 'not-sent'],
    [404, '', 'not-sent'],
    [422, 'false', 'not-accepted'],
    [500, '', 'problem'],
    [503, '', 'problem'],
  ])('%i %j -> %s', (status, body, expected) => {
    expect(outcomeOf(status, body)).toBe(expected);
  });
});

describe('sendToChallenge', () => {
  const flight: FlightInfoPayload = {
    airline: 'TEST Airline',
    flightNumber: 'TT 1234',
    arrivalDate: '2026-12-25',
    arrivalTime: '12:00',
    numOfGuests: 2,
    comments: 'Car seat please',
  };
  const requests: {
    method?: string;
    url?: string;
    headers: IncomingMessage['headers'];
    body: string;
  }[] = [];

  // A throwaway local server standing in for the challenge endpoint. Each path gives one kind of
  // reply.
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        requests.push({ method: req.method, url: req.url, headers: req.headers, body });
        switch (req.url) {
          case '/ok':
            res.writeHead(200).end('true');
            break;
          case '/false':
            res.writeHead(200).end('false');
            break;
          case '/created':
            res.writeHead(201).end('true');
            break;
          case '/422':
            res.writeHead(422).end('false');
            break;
          case '/401':
            res.writeHead(401).end();
            break;
          case '/500':
            res.writeHead(500).end();
            break;
          case '/redirect':
            res.writeHead(302, { location: '/ok' }).end();
            break;
          case '/drop':
            res.socket?.destroy();
            break;
          default:
            break;
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const send = (path: string) =>
    sendToChallenge(flight, 'test-token', 'Test Candidate', base + path);

  it('defaults to the real challenge endpoint', () => {
    expect(CHALLENGE_URL).toBe(
      'https://us-central1-crm-sdk.cloudfunctions.net/flightInfoChallenge',
    );
    expect(challengeUrl({})).toBe(CHALLENGE_URL);
  });

  it('lets only the emulator send somewhere else', () => {
    const stub = 'http://127.0.0.1:5201/demo/us-central1/challengeStub';
    expect(challengeUrl({ FUNCTIONS_EMULATOR: 'true', CHALLENGE_URL: stub })).toBe(stub);
    expect(challengeUrl({ FUNCTIONS_EMULATOR: 'true' })).toBe(CHALLENGE_URL);
    // Deployed, a stray setting changes nothing.
    expect(challengeUrl({ CHALLENGE_URL: stub })).toBe(CHALLENGE_URL);
  });

  it('POSTs the exact payload with the token and candidate headers', async () => {
    requests.length = 0;
    expect(await send('/ok')).toBe('sent');
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.method).toBe('POST');
    expect(request.headers['token']).toBe('test-token');
    expect(request.headers['candidate']).toBe('Test Candidate');
    expect(request.headers['content-type']).toBe('application/json');
    expect(JSON.parse(request.body)).toEqual(flight);
  });

  it.each([
    ['/false', 'problem'],
    ['/created', 'problem'],
    ['/422', 'not-accepted'],
    ['/401', 'not-sent'],
    ['/500', 'problem'],
  ])('%s -> %s', async (path, expected) => {
    expect(await send(path)).toBe(expected);
  });

  it('does not follow a redirect (a followed POST would become a GET)', async () => {
    requests.length = 0;
    expect(await send('/redirect')).toBe('problem');
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual(['POST /redirect']);
  });

  it('treats a dropped connection as a problem (the details may have arrived)', async () => {
    expect(await send('/drop')).toBe('problem');
  });

  it('treats a refused connection as not sent', async () => {
    // A port that was free a moment ago, so nothing is listening on it.
    const spare = createServer();
    await new Promise<void>((resolve) => spare.listen(0, '127.0.0.1', resolve));
    const { port } = spare.address() as AddressInfo;
    await new Promise((resolve) => spare.close(resolve));
    expect(await sendToChallenge(flight, 't', 'c', `http://127.0.0.1:${port}/`)).toBe('not-sent');
  });

  it('wakes the challenge endpoint with an empty GET that carries no token, and never fails', async () => {
    requests.length = 0;
    await wakeChallenge(base + '/ok');
    expect(requests).toHaveLength(1);
    const [{ method, headers, body }] = requests;
    expect({ method, body }).toEqual({ method: 'GET', body: '' });
    expect(headers).not.toHaveProperty('token');
    expect(headers).not.toHaveProperty('candidate');
    await expect(wakeChallenge(base + '/drop')).resolves.toBeUndefined();
  });

  it('logs an error when the challenge endpoint refuses the API token, without logging the token', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    await send('/401');
    expect(error).toHaveBeenCalledExactlyOnceWith(
      'The challenge endpoint refused the API token: check FLIGHT_API_TOKEN',
    );
    await send('/500');
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it('logs only the status, outcome and time taken, never the token or the details', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    await send('/ok');
    expect(info).toHaveBeenCalledWith('Challenge endpoint reply', {
      status: 200,
      outcome: 'sent',
      ms: expect.any(Number),
    });
    const logged = JSON.stringify(info.mock.calls);
    for (const secret of ['test-token', 'TT 1234', 'Car seat please', 'TEST Airline']) {
      expect(logged).not.toContain(secret);
    }
    info.mockRestore();
  });
});
