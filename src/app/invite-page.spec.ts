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
    history.replaceState(null, '', '/invite');
  });

  it('checks the link, removes it from the address bar and welcomes the guest', async () => {
    reply({ state: 'ok', name: 'Jordan Rivera' });
    await open('/invite#the-token');
    expect(JSON.parse(server.mock.calls[0][1]!.body as string)).toEqual({ token: 'the-token' });
    expect(location.hash).toBe('');
    expect(document.activeElement?.textContent).toContain('Welcome, Jordan Rivera');
    expect(host.querySelector('form')).not.toBeNull();
    // Wakes the server up, with no flight details.
    expect(server).toHaveBeenCalledTimes(2);
    expect(server.mock.calls[1][0]).toBe('/api/flight');
    expect(JSON.parse(server.mock.calls[1][1]!.body as string)).toEqual({ token: 'the-token' });
  });

  it('asks for a link, without calling the server, when there is none', async () => {
    await open('/invite');
    expect(host.textContent).toContain('Open your invitation link');
    expect(server).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid', 'That link didn’t work'],
    ['used', 'already sent'],
    ['expired', 'expired'],
    ['replaced', 'newer link'],
    ['closed', "can't be added"],
  ])('explains a link that is %s, and shows no form', async (state, heading) => {
    reply({ state });
    await open('/invite#the-token');
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.textContent).toContain(heading);
    expect(host.querySelector('form')).toBeNull();
    expect(server, 'nothing to wake up').toHaveBeenCalledOnce();
  });

  it('can try again when the check fails', async () => {
    server.mockRejectedValueOnce(new TypeError('network'));
    const { settle } = await open('/invite#the-token');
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
    await open('/invite');

    window.dispatchEvent(new Event('hashchange'));
    expect(reload).not.toHaveBeenCalled();

    history.replaceState(null, '', '/invite#another-token');
    window.dispatchEvent(new Event('hashchange'));
    expect(reload).toHaveBeenCalledOnce();
  });
});
