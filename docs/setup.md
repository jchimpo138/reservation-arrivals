# Setup and operation

How to run this app on your own Firebase project. To try it on your computer, the
[README](../README.md#run-it-locally) is enough.

## Sending from your computer

Locally, `CHALLENGE_URL` in `functions/.env.demo-reservation-arrivals` points `submitFlight` at
`challengeStub`, a stand-in that exists only in the emulator. Deployed code ignores
`CHALLENGE_URL` and always uses the real endpoint, and `challengeStub` is never deployed.

The stub answers `true`, so the guest sees the confirmation. Put one of these in Comments to see
another reply:

| In Comments     | The stub answers    | The guest sees                         |
| --------------- | ------------------- | -------------------------------------- |
| `test:422`      | 422                 | Not accepted                           |
| `test:401`      | 401 (a wrong token) | Not sent, and the server logs an error |
| `test:500`      | 500                 | A problem: may or may not have arrived |
| `test:false`    | 200 `false`         | A problem: may or may not have arrived |
| `test:no-reply` | nothing for 35 s    | A problem, after the 30-second timeout |

The emulator still needs `functions/.secret.local` (git-ignored) to start `submitFlight`. Any value
works, because it only goes to the stub: `npm run dev` runs `scripts/local-setup.mjs`, which creates
it with the placeholder `local-placeholder-not-a-token` when it's missing and never changes one
that exists.

To send for real from your computer, put the real token in `functions/.secret.local` and delete the
`CHALLENGE_URL` line from `functions/.env.demo-reservation-arrivals`. Put it back afterwards, and
never commit that change. Every local submission is then a **real one**, and opening a working guest
link sends the challenge endpoint an empty wake-up request.

## Setting up a Firebase project

Install the dependencies first: `npm install`, which also installs `functions/`.

1. Create a Firebase project on the Blaze plan and set a budget alert. Don't `firebase use` it:
   pass `--project <project-id>` instead, so the local default stays the demo project.
2. Create the Firestore database in `us-central1` (it can't be changed later), in production mode.
3. Register a web app, so Hosting serves its settings at `/__/firebase/init.json`.
4. In Authentication, turn on Email/Password (add the tester user with a strong password; share the
   sign-in privately, never in this repository) and turn on the Google sign-in provider (set a
   support email and confirm your Hosting domains under **Settings → Authorized domains**) so
   verified `@monsterrg.com` Google accounts can sign in. Leave **Settings → User actions → Enable
   create (sign-up)** on: with it off, Firebase refuses any Google account that hasn't signed in
   before. An account alone gives no access, because the server checks who can create links.
5. Create `functions/.env.<project-id>` (no secrets):

   ```
   APP_URL=<site's https address>
   CANDIDATE_NAME=<your name, as the challenge endpoint should see it>
   TESTER_UIDS=<tester user ID>
   ```

6. Run `firebase functions:secrets:set FLIGHT_API_TOKEN --project <project-id>` and paste
   the challenge endpoint's token when asked.
7. [Load the made-up guests](#loading-the-guests). The tester page only picks reservations whose
   flight is blank.
8. Run `firebase deploy --project <project-id>`, which builds the app first. On a new project, the
   first deploy asks how many days to keep old container images: accept the default. If it can't
   ask, such as in CI, it stops before releasing the site: run
   `firebase functions:artifacts:setpolicy --project <project-id> --location us-central1`, then
   deploy again.
9. Sign in at `<site-url>/`, create a link and open it.

The tester page stops creating links once 500 invitations exist, or every reservation with a blank
flight has one.

The security headers, including the Content Security Policy, are in
[firebase.json](../firebase.json). Anything new the pages load from another site has to be allowed
there. The policy blocks the Auth emulator, so sign in to the local tester page on port 4300, not 5200.

## Loading the guests

This script adds the 180 made-up customers and their 500 reservations to the demo user database. It
only adds what is missing, so it never changes a record that is already there or erases a flight.
On a database loaded when there were 200 reservations, it adds just the 300 new ones. It's a dry run
unless you add `--write`.

```sh
npm --prefix functions run load-guests -- --project <project-id>           # shows what it would add
npm --prefix functions run load-guests -- --project <project-id> --write   # adds them
```

A `demo-` project always uses the emulator. A real project needs
`gcloud auth application-default login`, and is refused while `FIRESTORE_EMULATOR_HOST` is set.
Locally, `seed` already loads them.

## Functions and data

| Function            | Path               | What it does                                                                 |
| ------------------- | ------------------ | ---------------------------------------------------------------------------- |
| `checkInvitation`   | `/api/invitation`  | Says what a link can do, and the guest's name and check-in day               |
| `checkTesterAuth`   | `/api/tester-auth` | Verifies whether a signed-in tester is authorized without touching Firestore |
| `generateMagicLink` | `/api/magic-link`  | Creates a link for an authorized tester, with check-in a week away           |
| `submitFlight`      | `/api/flight`      | Checks flight details and sends them to the challenge endpoint               |

The demo user database, in Firestore, stands in for Monster Reservations' CRM. It has three
collections:

- `customers/{customerId}`: `name` and `email`. A customer can have several reservations.
- `reservations/{reservationId}`: `customerId` and `checkinDate`, plus the flight: `airline`,
  `flightNumber`, `arrivalDate`, `arrivalTime`, `numOfGuests` and `comments`, and the
  `confirmationNumber` our server creates. These are `null` until the challenge endpoint confirms it
  received the flight. The number is never sent to it.
- `invitations/{tokenHash}`: `reservationId`, `expiresAt`, `status` (`active` or `used`), and once
  details are sent with it, `attempts` and `sendingUntil`

A link works through the end of check-in day. One that can't be used is `invalid`, `used` (the
guest's flight was already sent), `expired` (created more than 8 days ago) or `closed` (check-in day
is over, or there's no such reservation).
