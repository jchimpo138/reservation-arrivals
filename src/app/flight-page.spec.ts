import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FlightPage } from './flight-page';

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const DETAILS = {
  airline: 'Delta',
  flightNumber: 'DL1234',
  arrivalDate: inDays(30),
  arrivalTime: '14:30',
  numOfGuests: '2',
};

describe('FlightPage', () => {
  let fixture: ComponentFixture<FlightPage>;
  let page: HTMLElement;
  const server = vi.fn<typeof fetch>();
  const reply = (body: unknown, status = 200) =>
    server.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

  const field = (id: string) => page.querySelector<HTMLInputElement>(`#${id}`)!;
  function type(values: Record<string, string>) {
    for (const [id, value] of Object.entries(values)) {
      field(id).value = value;
      field(id).dispatchEvent(new Event('input'));
    }
  }
  const send = () => page.querySelector('form')!.dispatchEvent(new Event('submit'));
  /** Waits for the server's reply to be shown. */
  const settle = async () => {
    await new Promise((done) => setTimeout(done));
    await fixture.whenStable();
  };
  /** Whether the browser would ask before leaving the page. */
  const asksBeforeLeaving = () =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

  beforeEach(async () => {
    server.mockReset();
    vi.stubGlobal('fetch', server);
    fixture = TestBed.createComponent(FlightPage);
    fixture.componentRef.setInput('token', 'the-token');
    page = fixture.nativeElement;
    // The page finds what to focus by this name, as it is inside the app.
    const host = document.createElement('app-flight-page');
    document.body.append(host);
    host.append(page);
    await fixture.whenStable();
  });

  afterEach(() => {
    page.parentElement?.remove();
    vi.unstubAllGlobals();
  });

  it('sends the link and the details, then celebrates and moves focus to the result', async () => {
    reply({ outcome: 'sent' });
    type(DETAILS);
    send();
    await settle();

    const [url, options] = server.mock.calls[0];
    expect(url).toBe('/api/flight');
    expect(JSON.parse(options!.body as string)).toEqual({
      token: 'the-token',
      flight: { ...DETAILS, numOfGuests: 2 },
    });
    expect(page.querySelector('form')).toBeNull();
    expect(document.activeElement?.textContent).toContain('You’re all set!');
    expect(page.textContent).not.toContain("couldn't be closed");
  });

  it('says so when the details were sent but the link is still open', async () => {
    reply({ outcome: 'sent', linkClosed: false });
    type(DETAILS);
    send();
    await settle();
    expect(page.textContent).toContain('You’re all set!');
    expect(page.textContent).toContain("couldn't be closed");
  });

  it.each([
    ['not accepted', { outcome: 'not-accepted' }, 200, 'weren’t accepted'],
    ['not sent', { outcome: 'not-sent' }, 200, 'were not sent'],
    ['already being sent', { outcome: 'sending' }, 409, 'already being sent'],
    ['too many tries', { outcome: 'limit' }, 429, 'too many times'],
    ['a problem', { outcome: 'problem' }, 200, 'There was a problem'],
    ['an unknown outcome', { outcome: 'surprise' }, 200, 'There was a problem'],
    ['a server error', {}, 500, 'There was a problem'],
  ])('moves focus to the error and keeps the form for %s', async (_, body, status, message) => {
    reply(body, status);
    type(DETAILS);
    send();
    await settle();
    expect(document.activeElement?.getAttribute('role')).toBe('alert');
    expect(document.activeElement?.textContent).toContain(message);
    expect(field('airline').value).toBe('Delta');
    expect(page.textContent).not.toContain('all set');
  });

  it('never claims "not sent" when the connection is lost, and can be sent again', async () => {
    server.mockRejectedValueOnce(new TypeError('network'));
    type(DETAILS);
    send();
    await settle();
    expect(document.activeElement?.textContent).toContain('There was a problem');
    expect(page.textContent).not.toContain('were not sent');

    reply({ outcome: 'sent' });
    send();
    await settle();
    expect(page.textContent).toContain('You’re all set!');
  });

  it('checks the details first, and moves focus to the first problem', async () => {
    type({ ...DETAILS, flightNumber: 'banana', numOfGuests: '0' });
    send();
    await settle();
    expect(server).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field('flightNumber'));
    expect(page.querySelectorAll('[aria-invalid="true"]')).toHaveLength(2);
  });

  it('shows the problems the server finds', async () => {
    reply({ errors: { airline: 'From the server' } }, 400);
    type(DETAILS);
    send();
    await settle();
    expect(page.querySelector('#airline-error')?.textContent).toBe('From the server');
    expect(document.activeElement).toBe(field('airline'));
  });

  it('says the details were not accepted when the server blames no field', async () => {
    reply({ errors: {} }, 400);
    type(DETAILS);
    send();
    await settle();
    expect(document.activeElement?.textContent).toContain('weren’t accepted');
  });

  it('checks each field once the guest leaves it, then as they type', async () => {
    const error = () => page.querySelector('#flightNumber-error')!.textContent;
    type({ flightNumber: 'b' });
    await settle();
    expect(error(), 'first typing').toBe('');

    type({ flightNumber: '' });
    field('flightNumber').dispatchEvent(new Event('blur'));
    await settle();
    expect(error(), 'left blank').toBe('Enter the flight number');

    type({ flightNumber: 'ban' });
    await settle();
    expect(error(), 'wrong').toBe('Enter a flight number like BA117, DL89 or DL2549');

    type({ flightNumber: 'ba 117' });
    await settle();
    expect(error(), 'fixed').toBe('');
    expect(page.querySelector('#airline-error')!.textContent, 'not reached yet').toBe('');
  });

  it('asks about a flight number that does not match the airline, but still sends it', async () => {
    reply({ outcome: 'sent' });
    type({ ...DETAILS, flightNumber: 'AF1234' });
    field('flightNumber').dispatchEvent(new Event('blur'));
    await settle();
    expect(page.querySelector('[role="status"]')?.textContent).toContain('usually start with DL');
    send();
    await settle();
    expect(server).toHaveBeenCalledOnce();
  });

  it('keeps the button looking disabled until every field is valid', async () => {
    const button = page.querySelector('button[type="submit"]')!;
    expect(button.getAttribute('aria-disabled')).toBe('true');
    const { airline, ...rest } = DETAILS;
    type(rest);
    await settle();
    expect(button.getAttribute('aria-disabled'), 'one missing').toBe('true');
    type({ airline });
    await settle();
    expect(button.getAttribute('aria-disabled')).toBe('false');
  });

  it('shows every missing field after a try at sending, without asking before leaving', async () => {
    send();
    await settle();
    expect(page.querySelectorAll('[aria-invalid="true"]')).toHaveLength(5);
    expect(document.activeElement).toBe(field('airline'));
    expect(asksBeforeLeaving()).toBe(false);
  });

  it('reports a link that stopped working', async () => {
    const rejected = vi.fn();
    fixture.componentInstance.linkRejected.subscribe(rejected);
    reply({ state: 'expired' }, 403);
    type(DETAILS);
    send();
    await settle();
    expect(rejected).toHaveBeenCalledExactlyOnceWith('expired');
  });

  it('sends once when submitted twice in the same instant', async () => {
    reply({ outcome: 'sent' });
    type(DETAILS);
    send();
    send();
    await settle();
    expect(server).toHaveBeenCalledOnce();
  });

  it('asks before leaving only while typed details are unsent', async () => {
    expect(asksBeforeLeaving(), 'blank form').toBe(false);
    type(DETAILS);
    expect(asksBeforeLeaving(), 'typed').toBe(true);

    reply({ outcome: 'not-sent' });
    send();
    await settle();
    expect(asksBeforeLeaving(), 'failed').toBe(true);

    reply({ outcome: 'sent' });
    send();
    await settle();
    expect(asksBeforeLeaving(), 'sent').toBe(false);
  });
});
