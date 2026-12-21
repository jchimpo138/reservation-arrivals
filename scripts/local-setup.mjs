// Run by `npm run dev` (as `predev`) before the emulators start.
//
// The Functions emulator won't start submitFlight without functions/.secret.local, its local
// stand-in for Secret Manager. This creates one with a placeholder when it's missing, and never
// changes one that exists. Locally, the placeholder only ever goes to the challenge stub.
//
// The real API token is only in Google Secret Manager. No file in this repository contains it.
import { existsSync, writeFileSync } from 'node:fs';

const file = new URL('../functions/.secret.local', import.meta.url);

// Plainly not a token, so nobody mistakes it for one.
const PLACEHOLDER = 'local-placeholder-not-a-token';

if (!existsSync(file)) {
  writeFileSync(
    file,
    '# Placeholder for the local emulator only. The real token is in Secret Manager, never in this repo.\n' +
      `FLIGHT_API_TOKEN=${PLACEHOLDER}\n`,
  );
  console.log('Created functions/.secret.local with a placeholder token.');
}
