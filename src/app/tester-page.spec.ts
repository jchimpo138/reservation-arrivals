import { TestBed } from '@angular/core/testing';
import { TesterPage } from './tester-page';

interface FakeUser {
  uid?: string;
  email: string;
  providerData?: { providerId: string }[];
  getIdToken?: () => Promise<string>;
}

const firebase = vi.hoisted(() => {
  class MockGoogleAuthProvider {
    customParameters?: Record<string, string>;
    setCustomParameters = vi.fn((params: Record<string, string>) => {
      this.customParameters = params;
      return this;
    });
  }
  const browserPopupRedirectResolver = { type: 'popup' };
  const browserLocalPersistence = { type: 'LOCAL' };
  const indexedDBLocalPersistence = { type: 'INDEXEDDB' };
  return {
    auth: { currentUser: { getIdToken: async () => 'id-token' } as FakeUser | null },
    onChange: (_user: FakeUser | null) => {},
    initializeAuth: vi.fn(),
    signIn: vi.fn(),
    signInWithPopup: vi.fn(),
    signOut: vi.fn(),
    GoogleAuthProvider: MockGoogleAuthProvider,
    browserPopupRedirectResolver,
    browserLocalPersistence,
    indexedDBLocalPersistence,
  };
});
vi.mock('firebase/app', () => ({ initializeApp: () => ({}) }));
vi.mock('firebase/auth', () => ({
  initializeAuth: (...args: unknown[]) => {
    firebase.initializeAuth(...args);
    return firebase.auth;
  },
  GoogleAuthProvider: firebase.GoogleAuthProvider,
  browserPopupRedirectResolver: firebase.browserPopupRedirectResolver,
  browserLocalPersistence: firebase.browserLocalPersistence,
  indexedDBLocalPersistence: firebase.indexedDBLocalPersistence,
  connectAuthEmulator: () => undefined,
  onAuthStateChanged: (_auth: unknown, onChange: typeof firebase.onChange) => {
    firebase.onChange = onChange;
    return () => undefined;
  },
  signInWithEmailAndPassword: firebase.signIn,
  signInWithPopup: firebase.signInWithPopup,
  signOut: async (...args: unknown[]) => {
    await firebase.signOut(...args);
    firebase.auth.currentUser = null;
    firebase.onChange(null);
  },
}));

describe('TesterPage', () => {
  const server = vi.fn<typeof fetch>();
  const settle = () => new Promise((done) => setTimeout(done, 20));
  const okAuth = () => new Response(JSON.stringify({ authorized: true }), { status: 200 });

  function makeUser(overrides: Partial<FakeUser> = {}): FakeUser {
    return {
      email: 'tester@example.test',
      getIdToken: async () => 'id-token',
      ...overrides,
    };
  }

  async function open(user: FakeUser | null) {
    const hydrated = user ? { getIdToken: async () => 'id-token', ...user } : null;
    firebase.auth.currentUser = hydrated;
    const fixture = TestBed.createComponent(TesterPage);
    await settle();
    firebase.onChange(hydrated);
    await settle();
    await fixture.whenStable();
    const page: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => {
      page.querySelector<HTMLButtonElement>(selector)!.click();
      await settle();
      await fixture.whenStable();
    };
    return { fixture, page, press };
  }

  beforeEach(() => {
    server.mockReset();
    firebase.signIn.mockReset();
    firebase.signInWithPopup.mockReset();
    firebase.signOut.mockReset();
    firebase.auth.currentUser = makeUser();
    vi.stubGlobal('fetch', server);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows only the sign-in form and Google option when signed out', async () => {
    const { page } = await open(null);
    expect(page.querySelector('#password')).not.toBeNull();
    expect(page.querySelector('button.google-signin')?.textContent?.trim()).toBe(
      'Sign in with Google',
    );
    expect(page.querySelector('.main')).toBeNull();
    expect(firebase.initializeAuth).toHaveBeenCalledWith(expect.anything(), {
      persistence: [firebase.indexedDBLocalPersistence, firebase.browserLocalPersistence],
    });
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
    server
      .mockResolvedValueOnce(okAuth())
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ link: 'https://example.test/flight#abc', record })),
      );
    const { page, press } = await open({ email: 'tester@example.test' });
    await press('button.main');
    expect(server).toHaveBeenNthCalledWith(1, '/api/tester-auth', {
      method: 'POST',
      headers: { Authorization: 'Bearer id-token' },
    });
    expect(server).toHaveBeenNthCalledWith(2, '/api/magic-link', {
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
    await press('.copy-btn');
    expect(writeText).toHaveBeenCalledWith('https://example.test/flight#abc');
    expect(page.querySelector('[role="status"]')?.textContent).toBe('Copied');
    await press('.copy-btn');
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
    server.mockResolvedValueOnce(okAuth()).mockResolvedValueOnce(new Response(body, { status }));
    const { page, press } = await open({ email: 'tester@example.test' });
    await press('button.main');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(page.querySelector('a.main')).toBeNull();
    expect(page.querySelector('button.main'), 'can try again').not.toBeNull();
  });

  it('keeps the link on screen when another can’t be made', async () => {
    const link = (id: string) =>
      new Response(JSON.stringify({ link: `https://example.test/#${id}` }));
    server
      .mockResolvedValueOnce(okAuth())
      .mockResolvedValueOnce(link('first'))
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(link('second'));
    const { page, press } = await open({ email: 'tester@example.test' });
    await press('button.main');
    await press('.create-btn');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('Something went wrong');
    expect(page.querySelector<HTMLAnchorElement>('a.main')?.href).toBe(
      'https://example.test/#first',
    );

    await press('.create-btn');
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(page.querySelector<HTMLAnchorElement>('a.main')?.href).toBe(
      'https://example.test/#second',
    );
  });

  describe('Google sign-in and /api/tester-auth authorization', () => {
    it('signs in with Google popup, sends only the Bearer token to /api/tester-auth, and unlocks the dashboard on 200', async () => {
      const googleUser = makeUser({
        uid: 'google-uid-123',
        email: 'employee@example.test',
        providerData: [{ providerId: 'google.com' }],
        getIdToken: vi.fn().mockResolvedValue('google-id-token'),
      });
      firebase.signInWithPopup.mockImplementation(async () => {
        firebase.auth.currentUser = googleUser;
        firebase.onChange(googleUser);
        return { user: googleUser };
      });
      server.mockResolvedValueOnce(okAuth());

      const { page, press } = await open(null);
      await press('button.google-signin');

      expect(firebase.signInWithPopup).toHaveBeenCalledExactlyOnceWith(
        firebase.auth,
        expect.any(firebase.GoogleAuthProvider),
        firebase.browserPopupRedirectResolver,
      );
      expect(googleUser.getIdToken).toHaveBeenCalledOnce();
      expect(server).toHaveBeenCalledExactlyOnceWith('/api/tester-auth', {
        method: 'POST',
        headers: { Authorization: 'Bearer google-id-token' },
      });
      const [, requestInit] = server.mock.calls[0];
      expect(requestInit?.body).toBeUndefined();
      expect(JSON.stringify(server.mock.calls[0])).not.toContain('employee@example.test');
      expect(JSON.stringify(server.mock.calls[0])).not.toContain('google-uid-123');
      expect(page.querySelector('button.main')?.textContent?.trim()).toBe('Create magic link');
    });

    it('configures GoogleAuthProvider with prompt: select_account for account switching', async () => {
      firebase.signInWithPopup.mockRejectedValueOnce({ code: 'auth/popup-closed-by-user' });

      const { press } = await open(null);
      await press('button.google-signin');

      expect(firebase.signInWithPopup).toHaveBeenCalledOnce();
      const [, provider, resolver] = firebase.signInWithPopup.mock.calls[0];
      expect(provider).toBeInstanceOf(firebase.GoogleAuthProvider);
      expect(provider.setCustomParameters).toHaveBeenCalledExactlyOnceWith({
        prompt: 'select_account',
      });
      expect(provider.customParameters).toEqual({ prompt: 'select_account' });
      expect(resolver).toBe(firebase.browserPopupRedirectResolver);
    });

    it('keeps existing email/password login functional for authorized UID accounts', async () => {
      const sharedUser = makeUser({
        uid: 'shared-tester-uid',
        email: 'tester@example.org',
        providerData: [{ providerId: 'password' }],
        getIdToken: vi.fn().mockResolvedValue('password-id-token'),
      });
      firebase.signIn.mockImplementation(async () => {
        firebase.auth.currentUser = sharedUser;
        firebase.onChange(sharedUser);
        return { user: sharedUser };
      });
      server.mockResolvedValueOnce(okAuth());

      const { fixture, page, press } = await open(null);
      const emailInput = page.querySelector<HTMLInputElement>('#email')!;
      const passwordInput = page.querySelector<HTMLInputElement>('#password')!;
      emailInput.value = ' tester@example.org ';
      emailInput.dispatchEvent(new Event('input'));
      passwordInput.value = 'secret-pass';
      passwordInput.dispatchEvent(new Event('input'));
      await fixture.whenStable();

      await press('button[type="submit"]');

      expect(firebase.signIn).toHaveBeenCalledExactlyOnceWith(
        firebase.auth,
        'tester@example.org',
        'secret-pass',
      );
      expect(server).toHaveBeenCalledExactlyOnceWith('/api/tester-auth', {
        method: 'POST',
        headers: { Authorization: 'Bearer password-id-token' },
      });
      expect(page.querySelector('button.main')).not.toBeNull();
      expect(page.textContent).toContain('Signed in as tester@example.org');
    });

    it('supports signing out from both the authorized dashboard and the denied screen', async () => {
      server.mockResolvedValueOnce(okAuth());
      const { page, press } = await open({ email: 'tester@example.org' });
      expect(page.querySelector('button.main')).not.toBeNull();

      await press('.account button');
      expect(firebase.signOut).toHaveBeenCalledOnce();
      expect(page.querySelector('#password')).not.toBeNull();
      expect(page.querySelector('button.main')).toBeNull();

      server.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'not-a-tester' }), { status: 403 }),
      );
      const deniedUser = makeUser({
        email: 'unauthorized@example.test',
        providerData: [{ providerId: 'password' }],
      });
      firebase.onChange(deniedUser);
      await settle();
      expect(page.querySelector('button.main')).toBeNull();
      expect(page.querySelector('[role="alert"]')).not.toBeNull();

      await press('.account button');
      expect(firebase.signOut).toHaveBeenCalledTimes(2);
      expect(page.querySelector('#password')).not.toBeNull();
      expect(page.querySelector('[role="alert"]')).toBeNull();
    });

    it('automatically signs out an unauthorized Google account on HTTP 403 and returns to the login screen', async () => {
      const deniedUser = makeUser({
        uid: 'denied-google-uid',
        email: 'unauthorized@example.test',
        providerData: [{ providerId: 'google.com' }],
        getIdToken: vi.fn().mockResolvedValue('secret-google-token'),
      });
      const approvedUser = makeUser({
        uid: 'approved-google-uid',
        email: 'google-tester@example.test',
        providerData: [{ providerId: 'google.com' }],
        getIdToken: vi.fn().mockResolvedValue('approved-google-token'),
      });
      firebase.signInWithPopup
        .mockImplementationOnce(async () => {
          firebase.auth.currentUser = deniedUser;
          firebase.onChange(deniedUser);
          return { user: deniedUser };
        })
        .mockImplementationOnce(async () => {
          firebase.auth.currentUser = approvedUser;
          firebase.onChange(approvedUser);
          return { user: approvedUser };
        });
      server
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: 'not-a-tester' }), { status: 403 }),
        )
        .mockResolvedValueOnce(okAuth());

      const { page, press } = await open(null);
      await press('button.google-signin');

      expect(firebase.signOut).toHaveBeenCalledOnce();
      expect(page.querySelector('[role="alert"]')?.textContent).toBe(
        'For security, only @monsterrg.com email addresses are allowed access via Google sign-in.',
      );
      expect(page.querySelector('#password')).not.toBeNull();
      expect(page.querySelector('button.google-signin')).not.toBeNull();
      expect(page.querySelector('.main')).toBeNull();
      expect(page.querySelector('.summary')).toBeNull();
      expect(page.textContent).not.toContain('secret-google-token');
      expect(page.textContent).not.toContain('denied-google-uid');
      expect(page.textContent).not.toContain('unauthorized@example.test');

      // User can immediately retry with an authorized Google account.
      await press('button.google-signin');
      expect(page.querySelector('button.main')?.textContent?.trim()).toBe('Create magic link');
    });

    it('returns to the signed-out state on HTTP 401', async () => {
      server.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'sign-in-required' }), { status: 401 }),
      );
      const { page } = await open({
        email: 'revoked@example.test',
        providerData: [{ providerId: 'google.com' }],
      });

      expect(firebase.signOut).toHaveBeenCalledOnce();
      expect(page.querySelector('#password')).not.toBeNull();
      expect(page.querySelector('button.google-signin')).not.toBeNull();
      expect(page.querySelector('.main')).toBeNull();
      expect(page.querySelector('[role="alert"]')?.textContent).toContain('no longer valid');
    });

    it('denies access on network failure and allows retrying authorization', async () => {
      server
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(okAuth());
      const { page, press } = await open({
        email: 'employee@example.test',
        providerData: [{ providerId: 'google.com' }],
      });

      expect(page.querySelector('.main')).toBeNull();
      expect(page.querySelector('[role="alert"]')?.textContent).toBe(
        'Unable to verify tester access. Please try again.',
      );

      await press('button:not(.account button)');
      expect(server).toHaveBeenCalledTimes(2);
      expect(page.querySelector('button.main')).not.toBeNull();
    });

    it.each([
      ['non-200 status 500', new Response('{}', { status: 500 })],
      ['non-200 status 405', new Response('', { status: 405 })],
      ['authorized: false', new Response(JSON.stringify({ authorized: false }), { status: 200 })],
      ['empty object', new Response(JSON.stringify({}), { status: 200 })],
      ['string authorized', new Response(JSON.stringify({ authorized: 'true' }), { status: 200 })],
      [
        'extra fields in body',
        new Response(JSON.stringify({ authorized: true, extra: true }), { status: 200 }),
      ],
      ['non-JSON body', new Response('ok', { status: 200 })],
    ])('fails closed when /api/tester-auth returns %s', async (_, response) => {
      server.mockResolvedValueOnce(response);
      const { page } = await open({
        email: 'employee@example.test',
        providerData: [{ providerId: 'google.com' }],
      });

      expect(page.querySelector('.main')).toBeNull();
      expect(page.querySelector('[role="alert"]')?.textContent).toBe(
        'Unable to verify tester access. Please try again.',
      );
    });

    it.each([
      ['empty token', async () => ''],
      ['whitespace token', async () => '   '],
      ['rejected getIdToken', async () => Promise.reject(new Error('token failed'))],
    ])('fails closed without calling /api/tester-auth on %s', async (_, getIdToken) => {
      const { page } = await open({ email: 'employee@example.test', getIdToken });

      expect(server).not.toHaveBeenCalled();
      expect(page.querySelector('.main')).toBeNull();
      expect(page.querySelector('[role="alert"]')?.textContent).toContain(
        'Unable to verify tester access',
      );
    });

    it('does not render dashboard content while authorization is pending', async () => {
      let resolveAuth!: (res: Response) => void;
      server.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveAuth = resolve;
          }),
      );

      const fixture = TestBed.createComponent(TesterPage);
      await settle();
      firebase.onChange(makeUser({ email: 'employee@example.test' }));
      await settle();
      await fixture.whenStable();
      const page: HTMLElement = fixture.nativeElement;

      expect(page.querySelector('[role="status"]')?.textContent).toBe('Checking access…');
      expect(page.querySelector('.main')).toBeNull();
      expect(page.querySelector('.summary')).toBeNull();
      expect(page.textContent).not.toContain('Create a magic link');

      resolveAuth(okAuth());
      await settle();
      await fixture.whenStable();
      expect(page.querySelector('button.main')).not.toBeNull();
    });

    it('prevents repeated login attempts while authentication is in progress', async () => {
      let resolvePopup!: (value: unknown) => void;
      firebase.signInWithPopup.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePopup = resolve;
          }),
      );

      const { fixture, page } = await open(null);
      const googleBtn = page.querySelector<HTMLButtonElement>('button.google-signin')!;
      const submitBtn = page.querySelector<HTMLButtonElement>('button[type="submit"]')!;

      googleBtn.click();
      await fixture.whenStable();
      expect(googleBtn.getAttribute('aria-disabled')).toBe('true');
      expect(submitBtn.getAttribute('aria-disabled')).toBe('true');

      googleBtn.click();
      submitBtn.click();
      await settle();

      expect(firebase.signInWithPopup).toHaveBeenCalledOnce();
      expect(firebase.signIn).not.toHaveBeenCalled();

      resolvePopup({});
      await settle();
    });

    it('clears stale dashboard data when a subsequent authentication check fails', async () => {
      const record = {
        reservationId: 'MR-99999999',
        checkinDate: '2027-01-02',
        customerId: 'C-9999',
        name: 'Private Guest',
        email: 'private.guest@example.test',
      };
      server
        .mockResolvedValueOnce(okAuth())
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ link: 'https://example.test/flight#secret', record })),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: 'not-a-tester' }), { status: 403 }),
        );

      const { fixture, page, press } = await open({ email: 'tester@example.org' });
      await press('button.main');
      expect(page.querySelector('.summary')?.textContent).toContain('MR-99999999');
      expect(page.querySelector('.summary')?.textContent).toContain('Private Guest');

      firebase.onChange(
        makeUser({
          email: 'other@example.test',
          providerData: [{ providerId: 'google.com' }],
        }),
      );
      await settle();
      await fixture.whenStable();

      expect(page.querySelector('.main')).toBeNull();
      expect(page.querySelector('.summary')).toBeNull();
      expect(page.textContent).not.toContain('MR-99999999');
      expect(page.textContent).not.toContain('Private Guest');
      expect(page.textContent).not.toContain('https://example.test/flight#secret');
      expect(page.querySelector('[role="alert"]')?.textContent).toBe(
        'For security, only @monsterrg.com email addresses are allowed access via Google sign-in.',
      );
    });

    it('handles popup blocked, popup cancelled, and account-exists-with-different-credential safely', async () => {
      const { page, press } = await open(null);

      firebase.signInWithPopup.mockRejectedValueOnce({ code: 'auth/popup-blocked' });
      await press('button.google-signin');
      expect(page.querySelector('[role="alert"]')?.textContent).toBe(
        'Allow pop-ups for this site and try again.',
      );

      firebase.signInWithPopup.mockRejectedValueOnce({ code: 'auth/popup-closed-by-user' });
      await press('button.google-signin');
      expect(page.querySelector('[role="alert"]')).toBeNull();

      firebase.signInWithPopup.mockRejectedValueOnce({ code: 'auth/cancelled-popup-request' });
      await press('button.google-signin');
      expect(page.querySelector('[role="alert"]')).toBeNull();

      firebase.signInWithPopup.mockRejectedValueOnce({
        code: 'auth/account-exists-with-different-credential',
        message: 'internal firebase error detail',
      });
      await press('button.google-signin');
      const alert = page.querySelector('[role="alert"]')?.textContent ?? '';
      expect(alert).toBe('Sign-in failed. Use your existing sign-in method instead.');
      expect(alert).not.toContain('internal firebase error');
      expect(server).not.toHaveBeenCalled();
    });

    it('ignores a stale in-flight magic-link response after signing out', async () => {
      let resolveCreate!: (res: Response) => void;
      const staleRecord = {
        reservationId: 'MR-55555555',
        checkinDate: '2027-01-02',
        customerId: 'C-5555',
        name: 'Stale Guest',
        email: 'stale.guest@example.test',
      };
      server
        .mockResolvedValueOnce(okAuth())
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveCreate = resolve;
            }),
        )
        .mockResolvedValueOnce(okAuth());

      const { fixture, page, press } = await open({ email: 'tester@example.org' });
      page.querySelector<HTMLButtonElement>('button.main')!.click();
      await settle();
      await fixture.whenStable();
      expect(server).toHaveBeenCalledTimes(2);

      await press('.account button');
      expect(page.querySelector('#password')).not.toBeNull();
      expect(page.querySelector('.main')).toBeNull();

      resolveCreate(
        new Response(
          JSON.stringify({ link: 'https://example.test/flight#stale', record: staleRecord }),
        ),
      );
      await settle();
      await fixture.whenStable();

      expect(page.querySelector('#password')).not.toBeNull();
      expect(page.querySelector('.main')).toBeNull();
      expect(page.querySelector('.summary')).toBeNull();
      expect(page.querySelector('[role="alert"]')).toBeNull();
      expect(page.textContent).not.toContain('MR-55555555');
      expect(page.textContent).not.toContain('Stale Guest');
      expect(page.textContent).not.toContain('https://example.test/flight#stale');

      // A subsequent authorized session starts cleanly without the prior session's stale result.
      firebase.onChange(makeUser({ email: 'second@example.test' }));
      await settle();
      await fixture.whenStable();
      expect(page.querySelector('button.main')).not.toBeNull();
      expect(page.querySelector('.summary')).toBeNull();
      expect(page.textContent).not.toContain('MR-55555555');
    });

    it('ignores a stale authorization 200 response after switching to an unauthorized account', async () => {
      let resolveUserA!: (res: Response) => void;
      server
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveUserA = resolve;
            }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: 'not-a-tester' }), { status: 403 }),
        );

      const fixture = TestBed.createComponent(TesterPage);
      await settle();
      firebase.onChange(makeUser({ email: 'user-a@example.test' }));
      await settle();
      await fixture.whenStable();
      const page: HTMLElement = fixture.nativeElement;
      expect(page.querySelector('[role="status"]')?.textContent).toBe('Checking access…');

      firebase.onChange(
        makeUser({
          email: 'user-b@example.test',
          providerData: [{ providerId: 'google.com' }],
        }),
      );
      await settle();
      await fixture.whenStable();
      expect(page.querySelector('[role="alert"]')?.textContent).toBe(
        'For security, only @monsterrg.com email addresses are allowed access via Google sign-in.',
      );
      expect(page.querySelector('.main')).toBeNull();

      resolveUserA(okAuth());
      await settle();
      await fixture.whenStable();

      expect(page.querySelector('.main')).toBeNull();
      expect(page.textContent).not.toContain('Create a magic link');
      expect(page.querySelector('[role="alert"]')?.textContent).toBe(
        'For security, only @monsterrg.com email addresses are allowed access via Google sign-in.',
      );
    });

    it('ignores a stale authorization 200 response after signing out while checking access', async () => {
      let resolveAuth!: (res: Response) => void;
      server.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveAuth = resolve;
          }),
      );

      const fixture = TestBed.createComponent(TesterPage);
      await settle();
      firebase.onChange(makeUser({ email: 'user-a@example.test' }));
      await settle();
      await fixture.whenStable();
      const page: HTMLElement = fixture.nativeElement;
      expect(page.querySelector('[role="status"]')?.textContent).toBe('Checking access…');

      firebase.onChange(null);
      await settle();
      await fixture.whenStable();
      expect(page.querySelector('#password')).not.toBeNull();

      resolveAuth(okAuth());
      await settle();
      await fixture.whenStable();

      expect(page.querySelector('#password')).not.toBeNull();
      expect(page.querySelector('.main')).toBeNull();
      expect(page.textContent).not.toContain('Create a magic link');
    });

    it('ignores a pending authorization response if the component is destroyed mid-request', async () => {
      let resolveAuth!: (res: Response) => void;
      server.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveAuth = resolve;
          }),
      );

      const fixture = TestBed.createComponent(TesterPage);
      await settle();
      firebase.onChange(makeUser({ email: 'user-a@example.test' }));
      await settle();
      await fixture.whenStable();
      const page: HTMLElement = fixture.nativeElement;
      expect(server).toHaveBeenCalledOnce();
      expect(page.querySelector('[role="status"]')?.textContent).toBe('Checking access…');
      expect(page.querySelector('.main')).toBeNull();

      fixture.destroy();

      const response = okAuth();
      const readBody = vi.spyOn(response, 'json');
      resolveAuth(response);
      await settle();

      expect(readBody).not.toHaveBeenCalled();
      expect(page.querySelector('.main')).toBeNull();
      expect(page.textContent).not.toContain('Create a magic link');
    });

    it('shows the general account-denial message when an email/password account receives HTTP 403', async () => {
      const deniedPasswordUser = makeUser({
        uid: 'unlisted-password-uid',
        email: 'unlisted@example.test',
        providerData: [{ providerId: 'password' }],
        getIdToken: vi.fn().mockResolvedValue('password-denied-token'),
      });
      firebase.signIn.mockImplementation(async () => {
        firebase.auth.currentUser = deniedPasswordUser;
        firebase.onChange(deniedPasswordUser);
        return { user: deniedPasswordUser };
      });
      server.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'not-a-tester' }), { status: 403 }),
      );

      const { fixture, page, press } = await open(null);
      const emailInput = page.querySelector<HTMLInputElement>('#email')!;
      const passwordInput = page.querySelector<HTMLInputElement>('#password')!;
      emailInput.value = 'unlisted@example.test';
      emailInput.dispatchEvent(new Event('input'));
      passwordInput.value = 'secret-pass';
      passwordInput.dispatchEvent(new Event('input'));
      await fixture.whenStable();

      await press('button[type="submit"]');

      expect(firebase.signIn).toHaveBeenCalledExactlyOnceWith(
        firebase.auth,
        'unlisted@example.test',
        'secret-pass',
      );
      expect(server).toHaveBeenCalledExactlyOnceWith('/api/tester-auth', {
        method: 'POST',
        headers: { Authorization: 'Bearer password-denied-token' },
      });
      expect(page.querySelector('[role="alert"]')?.textContent).toBe(
        'This account is not authorized for tester access.',
      );
      expect(firebase.signOut).not.toHaveBeenCalled();
      expect(page.querySelector('.main')).toBeNull();
      expect(page.querySelector('.summary')).toBeNull();
      expect(page.querySelector('.link-preview')).toBeNull();
      expect(page.textContent).not.toContain('Create a magic link');
      expect(page.textContent).not.toContain('password-denied-token');
      expect(page.textContent).not.toContain('unlisted-password-uid');
      expect(page.textContent).not.toContain('unlisted@example.test');
    });
  });
});
