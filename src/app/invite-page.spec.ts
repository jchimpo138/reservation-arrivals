import { TestBed } from '@angular/core/testing';
import { InvitePage } from './invite-page';

describe('InvitePage', () => {
  const server = vi.fn<typeof fetch>();
  const reply = (body: unknown, status = 200) =>
    server.mockImplementation(async () => new Response(JSON.stringify(body), { status }));
  let host: HTMLElement;

  async function open(address: string) {
    history.replaceState(null, '', address);
    const fixture = TestBed.createComponent(InvitePage);
    // The page finds its heading by this name, as it is inside the app.
    host = document.createElement('app-invite-page');
    document.body.append(host);
    // Moves the real elements, which Angular keeps updating, directly under that name.
    const page: HTMLElement = fixture.nativeElement;
    host.append(...page.childNodes);
    const settle = async () => {
      await new Promise((done) => setTimeout(done));
      await fixture.whenStable();
    };
    await settle();
    return { settle, component: fixture.componentInstance };
  }

  beforeEach(() => {
    server.mockReset();
    vi.stubGlobal('fetch', server);
  });

  afterEach(() => {
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    history.replaceState(null, '', '/flight');
    sessionStorage.clear();
  });

  it('checks the link, removes it from the address bar and welcomes the guest', async () => {
    reply({ state: 'ok', name: 'Jordan Rivera', checkinDate: '2026-12-26' });
    await open('/flight#the-token');
    expect(JSON.parse(server.mock.calls[0][1]!.body as string)).toEqual({ token: 'the-token' });
    expect(location.hash).toBe('');
    expect(document.activeElement?.textContent).toContain('Welcome, Jordan Rivera');
    expect(host.textContent).toContain('You check in on Sat, Dec 26, 2026.');
    expect(host.querySelector('form')).not.toBeNull();
    // Wakes the server up, with no flight details.
    expect(server).toHaveBeenCalledTimes(2);
    expect(server.mock.calls[1][0]).toBe('/api/flight');
    expect(JSON.parse(server.mock.calls[1][1]!.body as string)).toEqual({ token: 'the-token' });
  });

  it('asks for a link, without calling the server, when there is none', async () => {
    await open('/flight');
    expect(host.textContent).toContain('Open your personal link');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/tester');
    expect(server).not.toHaveBeenCalled();
  });

  it('brings the form back when the page is reloaded, using the latest link', async () => {
    reply({ state: 'ok', name: 'Jordan Rivera' });
    await open('/flight#first-token');
    host.remove();
    await open('/flight#latest-token');
    host.remove();
    server.mockClear();

    await open('/flight');
    expect(JSON.parse(server.mock.calls[0][1]!.body as string)).toEqual({ token: 'latest-token' });
    expect(host.querySelector('form')).not.toBeNull();
  });

  it('still opens a link when the browser blocks storage', async () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    vi.stubGlobal('sessionStorage', {
      setItem: blocked,
      getItem: blocked,
      removeItem: blocked,
      clear: () => undefined,
    });
    reply({ state: 'ok', name: 'Jordan Rivera' });
    await open('/flight#the-token');
    expect(host.querySelector('form')).not.toBeNull();
    host.remove();

    await open('/flight');
    expect(host.textContent).toContain('Open your personal link');
  });

  it.each([
    ['invalid', 'That link didn’t work'],
    ['used', 'already been used'],
    ['expired', 'expired'],
    ['closed', "can't be added"],
  ])(
    'explains a link that is %s, shows no form, and clears the saved token',
    async (state, heading) => {
      reply({ state });
      await open('/flight#the-token');
      expect(document.activeElement?.tagName).toBe('H2');
      expect(document.activeElement?.textContent).toContain(heading);
      expect(host.querySelector('form')).toBeNull();
      expect(server, 'nothing to wake up').toHaveBeenCalledOnce();
      expect(sessionStorage.getItem('invitation-token')).toBeNull();
    },
  );

  it.each(['invalid', 'used', 'expired', 'closed'])(
    'gives a number to call for a link that is %s',
    async (state) => {
      reply({ state });
      await open('/flight#the-token');
      expect(host.textContent).toContain('contact your reservation agent');
      expect(host.querySelector('a[href^="tel:"]')?.textContent).toBe('1-800-TEST-NUM');
    },
  );

  it('tells a guest with a used link whom to contact', async () => {
    reply({ state: 'used' });
    await open('/flight#the-token');
    expect(host.textContent!.replace(/\s+/g, ' ')).toContain(
      'If this wasn’t you, or your flight has changed, please contact your reservation agent at 1-800-TEST-NUM.',
    );
  });

  it('swaps the welcome for the confirmation once the details are sent', async () => {
    reply({ state: 'ok', name: 'Jordan Rivera' });
    const { settle } = await open('/flight#the-token');
    const values = {
      airline: 'Delta',
      flightNumber: 'DL1234',
      arrivalDate: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
      arrivalTime: '14:30',
      numOfGuests: '2',
    };
    for (const [id, value] of Object.entries(values)) {
      const field = host.querySelector<HTMLInputElement>(`#${id}`)!;
      field.value = value;
      field.dispatchEvent(new Event('input'));
    }
    reply({ outcome: 'sent' });
    // The test browser can't open or close a dialog.
    HTMLDialogElement.prototype.showModal = HTMLDialogElement.prototype.close = () => undefined;
    host.querySelector('form')!.dispatchEvent(new Event('submit'));
    await new Promise((done) => setTimeout(done, 500)); // Send does nothing until then.
    host.querySelector<HTMLButtonElement>('dialog button.main')!.click();
    await settle();
    expect([...host.querySelectorAll('h2')].map((h2) => h2.textContent)).toEqual([
      'Flight details received',
    ]);
    expect(host.querySelector('.summary')!.textContent).toContain('Jordan Rivera');
    expect(sessionStorage.getItem('invitation-token')).toBeNull();

    // Reloading after submission returns cleanly to the landing page instead of a used-link loop.
    host.remove();
    server.mockClear();
    await open('/flight');
    expect(host.textContent).toContain('Open your personal link');
    expect(server).not.toHaveBeenCalled();
  });

  it('can try again when the check fails', async () => {
    server.mockRejectedValueOnce(new TypeError('network'));
    const { settle } = await open('/flight#the-token');
    expect(document.activeElement?.textContent).toContain('couldn’t load');

    reply({ state: 'ok', name: 'Jordan Rivera' });
    host.querySelector<HTMLButtonElement>('button.main')!.click();
    await settle();
    expect(document.activeElement?.textContent).toContain('Welcome');
  });

  it('starts over when another link is opened in the same tab', async () => {
    const reload = vi
      .spyOn(InvitePage.prototype as unknown as { reload(): void }, 'reload')
      .mockImplementation(() => undefined);
    await open('/flight');

    window.dispatchEvent(new Event('hashchange'));
    expect(reload).not.toHaveBeenCalled();

    history.replaceState(null, '', '/flight#another-token');
    window.dispatchEvent(new Event('hashchange'));
    expect(reload).toHaveBeenCalledOnce();
  });
});
