# Reservation Arrivals

A small demo of a guest workflow: a guest with an eligible reservation receives a one-time
link by email, presses **Continue**, and submits their flight arrival details, which the
server forwards to the MRG flight-info API.

**Status:** project setup only. No features are built yet.

## Stack

- Angular (standard CLI setup), served by Firebase Hosting
- Cloud Functions for Firebase (TypeScript), us-central1
- Firestore for simulated reservations and invitations (browsers have no direct access)
- Secret Manager for the MRG API token

## Run locally

Needs Node 22 and the Firebase CLI.

```sh
npm install
npm --prefix functions install
npm run build                     # Hosting serves the built app
npm --prefix functions run build
firebase emulators:start          # Hosting 5200, Functions 5201, Firestore 8280, UI 4010
npm start                         # optional: live-reload app on 4300, /api goes to Hosting
```

The project ID is `demo-reservation-arrivals`. The `demo-` prefix keeps the emulators
offline: nothing touches a real Firebase project.

Unit tests: `npm test`.
