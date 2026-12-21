import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FlightForm } from './flight-form';

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const DETAILS = {
  airline: 'Delta',
  flightNumber: 'DL1234',
  arrivalDate: inDays(30),
  arrivalTime: '14:30',
  numOfGuests: '2',
};

describe('FlightForm', () => {
  let fixture: ComponentFixture<FlightForm>;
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
  const review = () => page.querySelector('form')!.dispatchEvent(new Event('submit'));
  const dialog = () => page.querySelector('dialog')!;
  const [EDIT, SEND] = [0, 1];
  const press = (button: number) => dialog().querySelectorAll('button')[button].click();
  let clock = 0;
  const send = () => {
    review();
    clock += 500;
    press(SEND);
  };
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
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    // The test browser can't open or close a dialog.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    fixture = TestBed.createComponent(FlightForm);
    fixture.componentRef.setInput('token', 'the-token');
    fixture.componentRef.setInput('name', 'Jordan Rivera');
    page = fixture.nativeElement;
    // The page finds what to focus by this name, as it is inside the app.
    const host = document.createElement('app-flight-form');
    document.body.append(host);
    host.append(page);
    await fixture.whenStable();
  });

  afterEach(() => {
    page.parentElement?.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('sends the link and the details, then celebrates and moves focus to the result', async () => {
    reply({ outcome: 'sent', reservationId: 'res-1' });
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
    expect(document.activeElement?.textContent).toContain('Flight details received');
    expect(page.querySelector('.summary')!.textContent).toContain('res-1');
    expect(page.textContent).not.toContain("couldn't be closed");
  });

  it('shows the arrival date and time the way people write them', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-01T12:00Z'));
    reply({ outcome: 'sent' });
    type({ ...DETAILS, arrivalDate: '2027-01-10' });
    send();
    await settle();
    const shown = [...page.querySelectorAll('dd')].map((each) => each.textContent.trim());
    expect(shown.slice(0, 3)).toEqual(['Jordan Rivera', 'Sun, Jan 10, 2027', '2:30\u202fPM']);
  });

  it('shows the confirmation number and whom to contact, and can be printed', async () => {
    reply({ outcome: 'sent', reservationId: 'MR-12345678', confirmationNumber: 'FL-7K3M9QXP' });
    type(DETAILS);
    send();
    await settle();
    expect(page.querySelector('.summary')!.textContent).toContain('FL-7K3M9QXP');
    expect(page.textContent).toContain(
      'If your flight changes, please contact your reservation agent at 1-800-TEST-NUM.',
    );

    const print = vi.fn();
    vi.stubGlobal('print', print);
    page.querySelector('button')!.click();
    expect(print).toHaveBeenCalledOnce();
  });

  it('says so when the details were sent but the link is still open', async () => {
    reply({ outcome: 'sent', linkClosed: false });
    type(DETAILS);
    send();
    await settle();
    expect(page.textContent).toContain('Flight details received');
    expect(page.textContent).toContain("couldn't be closed");
    expect(page.textContent, 'it was never saved').not.toContain('Confirmation');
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
    expect(page.textContent).not.toContain('Flight details received');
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
    expect(page.textContent).toContain('Flight details received');
  });

  it('sends nothing while offline, says so, and sends once back online', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    type(DETAILS);
    send();
    await settle();
    expect(server).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute('role')).toBe('alert');
    expect(document.activeElement?.textContent).toContain('You’re offline');
    expect(field('airline').value).toBe('Delta');

    online.mockReturnValue(true);
    reply({ outcome: 'sent' });
    send();
    await settle();
    expect(page.textContent).toContain('Flight details received');
  });

  it('shows the details to check, and sends nothing before Send is pressed', async () => {
    type({ ...DETAILS, flightNumber: 'dl 1234', comments: 'Late arrival' });
    review();
    await settle();
    expect(dialog().open).toBe(true);
    for (const shown of ['Delta', 'DL1234', 'Late arrival']) {
      expect(dialog().textContent).toContain(shown);
    }
    expect(server).not.toHaveBeenCalled();
    expect(asksBeforeLeaving()).toBe(true);
  });

  it('goes back to the same details with Edit, then shows what changed', async () => {
    const typed = { ...DETAILS, comments: 'Late arrival' };
    type(typed);
    review();
    await settle();
    press(EDIT);
    await settle();
    expect(dialog().open).toBe(false);
    for (const [id, value] of Object.entries(typed)) expect(field(id).value, id).toBe(value);
    expect(server).not.toHaveBeenCalled();

    type({ numOfGuests: '3' });
    reply({ outcome: 'sent' });
    send();
    await settle();
    expect(JSON.parse(server.mock.calls[0][1]!.body as string).flight.numOfGuests).toBe(3);
  });

  it('ignores a double-click on Review that lands on Send', async () => {
    type(DETAILS);
    review();
    clock += 499;
    press(SEND);
    await settle();
    expect(server).not.toHaveBeenCalled();
    expect(dialog().open).toBe(true);
  });

  it('checks the details first, and moves focus to the first problem', async () => {
    type({ ...DETAILS, flightNumber: 'banana', numOfGuests: '0' });
    review();
    await settle();
    expect(dialog().open).toBe(false);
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

  it('refuses an arrival more than 30 days away, and says the last day allowed', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-19T12:00Z'));
    type({ ...DETAILS, arrivalDate: '2027-10-02' });
    review();
    await settle();
    expect(page.querySelector('#arrivalDate-error')!.textContent).toBe('Latest is Jan 19');
    expect(dialog().open).toBe(false);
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
    expect(error(), 'wrong').toBe('Enter a flight number like DL2549');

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
    expect(page.querySelector('[role="status"]')?.textContent).toContain(
      'Delta usually uses DL—please double-check.',
    );
    send();
    await settle();
    expect(server).toHaveBeenCalledOnce();
  });

  it('fills in the airline’s code, and never changes a flight number that has its digits', async () => {
    const hint = () => page.querySelector('#flightNumber-hint')!.textContent;
    type({ airline: 'Delta Air Lines' });
    await settle();
    expect(field('flightNumber').value).toBe('DL');
    expect(hint()).toContain('Delta usually uses DL.');

    type({ airline: 'United' });
    expect(field('flightNumber').value, 'follows the airline').toBe('UA');
    type({ airline: 'Banana Air' });
    await settle();
    expect(field('flightNumber').value, 'not in the list').toBe('');
    expect(hint()).toContain('For example');

    type({ airline: 'Delta', flightNumber: 'AF123' });
    type({ airline: 'United' });
    expect(field('flightNumber').value).toBe('AF123');
  });

  it('adds the code to a bare number when the guest leaves the field or sends', async () => {
    reply({ outcome: 'sent' });
    type({ ...DETAILS, flightNumber: '1234' });
    field('flightNumber').dispatchEvent(new Event('focusout', { bubbles: true }));
    expect(field('flightNumber').value).toBe('DL1234');

    type({ flightNumber: 'DLDL1234' });
    send();
    await settle();
    expect(JSON.parse(server.mock.calls[0][1]!.body as string).flight.flightNumber).toBe('DL1234');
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
    review();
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

  it('sends once when Send is pressed twice in the same instant', async () => {
    reply({ outcome: 'sent' });
    type(DETAILS);
    review();
    clock += 500;
    press(SEND);
    press(SEND);
    review(); // Nor can the form be opened for review while it is sending.
    expect(dialog().open).toBe(false);
    await settle();
    expect(server).toHaveBeenCalledOnce();
  });

  it('gives a number to call, with no question about leaving, once the link is out of tries', async () => {
    reply({ outcome: 'limit' }, 429);
    type(DETAILS);
    send();
    await settle();
    expect(page.querySelector('a[href^="tel:"]')?.textContent).toBe('1-800-TEST-NUM');
    expect(asksBeforeLeaving()).toBe(false);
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

  it('pre-fills arrivalDate from checkinDate, shows a heads-up if changed, and still allows it', async () => {
    const checkin = inDays(7);
    fixture.componentRef.setInput('checkinDate', checkin);
    await fixture.whenStable();
    expect(field('arrivalDate').value).toBe(checkin);
    expect(asksBeforeLeaving(), 'untouched pre-fill does not warn').toBe(false);
    expect(page.querySelector('#arrival-hint')!.parentElement!.textContent).not.toContain(
      'resort pickup',
    );

    type({ ...DETAILS, arrivalDate: inDays(10) });
    await settle();
    expect(asksBeforeLeaving(), 'edited pre-fill warns').toBe(true);
    expect(page.querySelector('#arrival-hint')!.parentElement!.textContent).toContain(
      'Please confirm: resort pickup is typically on your check-in date.',
    );

    review();
    await settle();
    expect(dialog().open).toBe(true);
  });
});
