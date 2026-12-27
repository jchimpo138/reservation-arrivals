import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  indexedDBLocalPersistence,
  initializeAuth,
  type Auth,
} from 'firebase/auth';

let auth: Promise<Auth> | undefined;

/**
 * Firebase Auth, set up once. On this computer it uses the Auth emulator (port as in
 * firebase.json); on the live site, the project's settings, which Firebase Hosting serves at
 * /__/firebase/init.json, so no project settings are kept in the code.
 */
export function testerAuth(): Promise<Auth> {
  return (auth ??= (async () => {
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    const config = local
      ? {
          apiKey: 'demo-api-key',
          projectId: 'demo-reservation-arrivals',
          authDomain: 'demo-reservation-arrivals.firebaseapp.com',
        }
      : await (await fetch('/__/firebase/init.json')).json();
    // Not getAuth(), which would load the pop-up sign-in scripts for everyone. The tester page
    // passes the resolver they need only when someone signs in with Google.
    const testerAuth = initializeAuth(initializeApp(config), {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    });
    if (local) connectAuthEmulator(testerAuth, 'http://127.0.0.1:9399', { disableWarnings: true });
    return testerAuth;
  })().catch((error) => {
    auth = undefined; // The next try starts over, such as after a lost connection.
    throw error;
  }));
}
