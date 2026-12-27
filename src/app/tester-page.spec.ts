import { TestBed } from '@angular/core/testing';
import { TesterPage } from './tester-page';

const firebase = vi.hoisted(() => ({
  auth: { currentUser: { getIdToken: async () => 'id-token' } },
  onChange: (_user: { email: string } | null) => {},
  signIn: vi.fn(),
  signInWithPopup: vi.fn(),
}));
vi.mock('firebase/app', () => ({ initializeApp: () => ({}) }));
vi.mock('firebase/auth', () => ({
  initializeAuth: () => firebase.auth,
  browserLocalPersistence: {},
  indexedDBLocalPersistence: {},
  connectAuthEmulator: () => undefined,
  onAuthStateChanged: (_auth: unknown, onChange: typeof firebase.onChange) => {
    firebase.onChange = onChange;
    return () => undefined;
  },
  signInWithEmailAndPassword: firebase.signIn,
  signInWithPopup: firebase.signInWithPopup,
  browserPopupRedirectResolver: {},
  GoogleAuthProvider: class {
    setCustomParameters() {}
  },
  signOut: async () => firebase.onChange(null),
}));

describe('TesterPage', () => {
  const server = vi.fn<typeof fetch>();
  const settle = () => new Promise((done) => setTimeout(done, 20));

  async function open(user: { email: string } | null) {
    const fixture = TestBed.createComponent(TesterPage);
    await settle();
    firebase.onChange(user);
    await fixture.whenStable();
    const page: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => {
      page.querySelector<HTMLButtonElement>(selector)!.click();
      await settle();
      await fixture.whenStable();
    };
    return { page, press };
  }

  beforeEach(() => {
    server.mockReset();
    firebase.signIn.mockReset();
    vi.stubGlobal('fetch', server);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows only the sign-in form when signed out', async () => {
    const { page } = await open(null);
    expect(page.querySelector('#password')).not.toBeNull();
    expect(page.querySelector('.main')).toBeNull();
  });

  it.each(['auth/wrong-password', 'auth/user-not-found', 'auth/invalid-credential'])(
    'says the same thing for %s, so it never reveals who has an account',
    async (code) => {
      firebase.signIn.mockRejectedValue({ code });
      const { page, press } = await open(null);
      await press('button[type="submit"]');
      expect(page.querySelector('[role="alert"]')?.textContent).toBe(
        'The email or password is incorrect.',
      );
    },
  );

  it('signs in with Google, and explains a closed window', async () => {
    const { page, press } = await open(null);
    firebase.signInWithPopup.mockRejectedValueOnce({ code: 'auth/popup-closed-by-user' });
    await press('button.google');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('window closed');

    firebase.signInWithPopup.mockImplementationOnce(async () =>
      firebase.onChange({ email: 'anyone@example.test' }),
    );
    await press('button.google');
    expect(page.querySelector('.account')?.textContent).toContain('anyone@example.test');
    expect(page.querySelector('button.main'), 'can create a link').not.toBeNull();
  });

  it('shows and hides the typed password, and hides it again when signing in', async () => {
    firebase.signIn.mockRejectedValue({ code: 'auth/wrong-password' });
    const { page, press } = await open(null);
    const type = () => page.querySelector<HTMLInputElement>('#password')!.type;
    expect(type()).toBe('password');
    await press('.password button');
    expect(type()).toBe('text');
    await press('.password button');
    expect(type()).toBe('password');
    await press('.password button');
    await press('button[type="submit"]');
    expect(type()).toBe('password');
  });

  it('creates a link with the tester’s sign-in, to open or copy', async () => {
    const record = {
      reservationId: 'MR-12345678',
      checkinDate: '2027-01-02',
      customerId: 'C-1001',
      name: 'Jordan Rivera',
      email: 'jordan.rivera@example.test',
    };
    server.mockResolvedValue(
      new Response(JSON.stringify({ link: 'https://example.test/flight#abc', record })),
    );
    const { page, press } = await open({ email: 'tester@example.test' });
    await press('button.main');
    expect(server).toHaveBeenCalledExactlyOnceWith('/api/magic-link', {
      method: 'POST',
      headers: { Authorization: 'Bearer id-token' },
    });
    expect(page.querySelector<HTMLAnchorElement>('a.main')?.href).toBe(
      'https://example.test/flight#abc',
    );
    expect(page.querySelector('.link-preview code')?.textContent).toBe(
      'https://example.test/flight#abc',
    );

    const shown = () => page.querySelector('.summary')?.textContent;
    for (const text of [
      'MR-12345678',
      'C-1001',
      'Jordan Rivera',
      'Sat, Jan 2, 2027',
      record.email,
      'Airline',
      'Flight number',
      'Arrival date',
      'Arrival time',
      'Number of guests',
      'Comments',
      'Confirmation',
    ])
      expect(shown(), 'the record the link is for').toContain(text);

    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await press('.actions button');
    expect(writeText).toHaveBeenCalledWith('https://example.test/flight#abc');
    expect(page.querySelector('[role="status"]')?.textContent).toBe('Copied');
    await press('.actions button');
    expect(page.querySelector('[role="status"]')?.textContent).toContain("Couldn't copy");
    expect(page.querySelector('a.main'), 'the link is still there').not.toBeNull();
    expect(shown(), 'and so is the record').toContain('MR-12345678');
  });

  it.each([
    [200, '{"state":"unavailable"}', 'No test reservations are available'],
    [401, '{}', 'sign-in has expired'],
    [403, '{}', "isn't allowed"],
    [500, 'not json', 'Something went wrong'],
  ])('explains a %i reply, and shows no link', async (status, body, message) => {
    server.mockResolvedValue(new Response(body, { status }));
    const { page, press } = await open({ email: 'tester@example.test' });
    await press('button.main');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(page.querySelector('a.main')).toBeNull();
    expect(page.querySelector('button.main'), 'can try again').not.toBeNull();
  });
});
