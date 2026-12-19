import { TestBed } from '@angular/core/testing';
import { TesterPage } from './tester-page';

const firebase = vi.hoisted(() => ({
  auth: { currentUser: { getIdToken: async () => 'id-token' } },
  onChange: (_user: { email: string } | null) => {},
  signIn: vi.fn(),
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
    expect(page.textContent).not.toContain('Generate Magic Link');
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

  it('creates a link with the tester’s sign-in and shows it', async () => {
    server.mockResolvedValue(new Response('{"link":"https://example.test/invite#abc"}'));
    const { page, press } = await open({ email: 'tester@example.test' });
    await press('button.main');
    expect(server).toHaveBeenCalledExactlyOnceWith('/api/magic-link', {
      method: 'POST',
      headers: { Authorization: 'Bearer id-token' },
    });
    expect(page.querySelector<HTMLInputElement>('#link')?.value).toBe(
      'https://example.test/invite#abc',
    );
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
    expect(page.querySelector('#link')).toBeNull();
  });
});
