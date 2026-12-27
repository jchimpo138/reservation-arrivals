import { testerAuth } from './tester-auth';

vi.mock('firebase/app', () => ({ initializeApp: (config: object) => ({ config }) }));
vi.mock('firebase/auth', () => ({
  initializeAuth: (app: object) => ({ app }),
  connectAuthEmulator: () => undefined,
  browserLocalPersistence: {},
  indexedDBLocalPersistence: {},
}));

describe('testerAuth', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts over after the settings fail to load, then is set up only once', async () => {
    const settings = { apiKey: 'live-key' };
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ json: async () => settings });
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('location', { hostname: 'example.test' }); // Not this computer: the live site.

    await expect(testerAuth()).rejects.toThrow('Failed to fetch');
    const auth = await testerAuth();
    expect(auth.app).toEqual({ config: settings });
    expect(await testerAuth()).toBe(auth);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
