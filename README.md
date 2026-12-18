# Reservation Arrivals

A small demo of MRG's arrival-flight workflow. About a week before a trip, a guest receives a
magic link. Opening it shows a personal welcome and a flight form, and the details they submit
are forwarded by the server to the MRG flight-info API.

There is no email delivery: reviewers create magic links themselves on the
[tester page](#tester-page) and open them like a guest would.

**Status:** deployed to the `mrg-flight-info` project at <https://mrg-flight-info.web.app>, and
checked end to end with a real MRG submission. See [Production setup](#production-setup).

## How it works

1. **A tester creates a link.** At `/tester` they sign in and press **Generate Magic Link**. The
   server checks the account, picks a random test reservation, creates an invitation and returns
   its link, which the tester can copy or open.
2. **The guest opens the link** (`/invite#<token>`). The page takes the token out of the address
   bar and keeps it only in memory, then asks the server to check it. Checking never uses up or
   changes the link. A valid link shows "Welcome, {name}" and the flight form on the same page.
3. **The guest submits the form.** The server checks the link again, validates the details and
   sends them to MRG. The link is marked used only when MRG confirms it received them. After any
   failure the link stays valid, the form keeps what the guest typed, and they can try again.

### Magic links

- The token is 32 random bytes (base64url) and carries no information. It sits after the `#`, so
  browsers never send it in a page request. Only its SHA-256 hash is stored, as the invitation's
  document ID; the token itself is never stored or logged.
- A link works for 7 days from when it is created, for as many visits as needed, until flight
  details are sent with it. There are no guest accounts, passwords or sessions.
- Refreshing the page needs the link again, because the token is kept only in memory.
- What the guest sees for a link that can't be used:

| State      | Meaning                                                     |
| ---------- | ----------------------------------------------------------- |
| `invalid`  | No such link.                                               |
| `used`     | Flight details were already sent with it.                   |
| `expired`  | More than 7 days old.                                       |
| `replaced` | A newer link was issued for the reservation (issue script). |
| `closed`   | The reservation isn't eligible, or its arrival date passed. |

### Flight submission and MRG

The browser sends `{ token, flight }` to `POST /api/flight`. The server sends MRG exactly this
payload, built by the same `validateFlight()` (`shared/flight.ts`) the form uses:

```ts
interface FlightInfoPayload {
  airline: string;
  arrivalDate: string; // YYYY-MM-DD
  arrivalTime: string; // HH:MM, 24-hour
  flightNumber: string;
  numOfGuests: number;
  comments?: string; // left out when blank
}
```

No token, reservation ID, user ID or other field is ever added. The request goes to
`https://us-central1-crm-sdk.cloudfunctions.net/flightInfoChallenge` with the `token` header (the
MRG API token, from Secret Manager) and the `candidate` header (`CANDIDATE_NAME`). Redirects are
not followed, and the request times out after 15 seconds.

| MRG reply                       | Outcome        | Guest sees                                  | Link        |
| ------------------------------- | -------------- | ------------------------------------------- | ----------- |
| `200` with body `true`          | `sent`         | A confirmation and a summary                | Marked used |
| `422`                           | `not-accepted` | "…were not sent. They were not accepted, …" | Stays valid |
| Other `4xx`, or never connected | `not-sent`     | "…were not sent. Please try again."         | Stays valid |
| Anything else (5xx, timeout, …) | `problem`      | "There was a problem sending…"              | Stays valid |

Failures are shown above the form, which keeps what the guest typed. If MRG confirms but the link
can't be marked used, the guest still sees the confirmation, with a note that there's no need to
send the details again, and the error is logged.

### Tester page

- Sign-in uses Firebase Authentication with email and password, through the Firebase JS SDK. The
  page has no sign-up form, and it is loaded only when opened, so guests never download it.
- The page is not the security boundary; the server is. `POST /api/magic-link`
  (`generateMagicLink`) needs a valid Firebase ID token in `Authorization: Bearer <token>` (401
  otherwise) from an account whose user ID is listed in `TESTER_UIDS` (403 otherwise). The token
  is checked with `verifyIdToken(token, true)`, so disabling the account stops it at once.
- The server picks a random reservation from `TEST_RESERVATIONS` that is still eligible with an
  arrival date that hasn't passed. It ignores the request body, so the browser can't choose the
  guest. If none is open, the page says no test reservations are available.
- At most 50 links are created in total across `TEST_RESERVATIONS`, counting every invitation for
  those reservations, used or not. Listing new test reservations starts the count again.
- Each link is a new invitation and changes no other, so testers never affect each other's links.

Every submission made with a generated link is a **real submission to MRG** (sent as
`CANDIDATE_NAME`), so please don't enter personal information.

### Data

Firestore, with security rules that deny all browser access; only the functions (Admin SDK) read
and write it.

- `reservations/{reservationId}`: `name`, `userId`, `email`, `arrivalDate` (YYYY-MM-DD),
  `eligible`. Simulated MRG reservations.
- `invitations/{tokenHash}`: `reservationId`, `expiresAt`, `status` (`active`, `used` or
  `replaced`).

### Functions

All accept POST only and sit behind Firebase Hosting rewrites, so the site and its API share one
address. Link tokens are read only from a JSON body.

| Route             | Function            | Does                                                          |
| ----------------- | ------------------- | ------------------------------------------------------------- |
| `/api/magic-link` | `generateMagicLink` | Tester only: creates a link for a random test reservation     |
| `/api/invitation` | `checkInvitation`   | Checks a link; returns the guest's name only if it's valid    |
| `/api/flight`     | `submitFlight`      | Checks the link again, sends to MRG, marks it used on success |

## Stack

- Angular (standard CLI setup), served by Firebase Hosting
- Cloud Functions for Firebase (TypeScript), us-central1, at most 5 instances each
- Firestore for simulated reservations and invitations
- Firebase Authentication for the tester account
- Secret Manager for the MRG API token

## Prerequisites

- Node.js 22.22.3 or later (Angular 22 needs it)
- Java 25 or later (the Firestore emulator runs on Java)
- Firebase CLI 16 or later: `npm install -g firebase-tools`

## One-time setup

```sh
npm install
npm --prefix functions install
```

**Optional:** to send flight details to the real MRG endpoint from your computer, create
`functions/.secret.local` (git-ignored) with the API token:

```
FLIGHT_API_TOKEN=<token>
```

With it, every submission from the form is a real POST to MRG, sent as `Test Candidate` (set in
`functions/.env.demo-reservation-arrivals`). Without it, the functions have no MRG token to send,
so don't expect local submissions to succeed. (Exactly what happens then hasn't been tested, to
avoid calling MRG.)

## Run locally

```sh
npm run build                     # Hosting serves the built app
npm --prefix functions run build
firebase emulators:start --project demo-reservation-arrivals   # Hosting 5200, Functions 5201, Firestore 8280, Auth 9399, UI 4010
npm --prefix functions run seed   # reservations, guest links and the tester account
npm start                         # live-reload app on 4300; /api goes to Hosting
```

`seed` empties the emulator and prints:

- one guest link each for `res-1001` (valid), `res-1002` (expired) and `res-1003` (not
  eligible), so every guest page can be seen without signing in;
- the test reservations `test-1` and `test-2`, listed in `TEST_RESERVATIONS`;
- the emulator-only tester account, `tester@example.test` / `emulator-only-password`. Its user ID,
  `tester-1`, is listed in `TESTER_UIDS`.

Then open `http://localhost:4300/tester`, or a seeded link. Links point to
`http://localhost:4300`, so `npm start` must be running. They also work on the Hosting emulator if
you replace `localhost:4300` with `127.0.0.1:5200` (it serves the last `npm run build`).

The project ID is `demo-reservation-arrivals`. The `demo-` prefix means no real Firebase project
is used. The emulators are not fully offline, though: if a secret is missing from
`functions/.secret.local`, the Functions emulator tries Google Secret Manager (and gets a
permission error for the demo project).

## Production setup

These steps have been done for the `mrg-flight-info` project, whose settings are in
`functions/.env.mrg-flight-info`. They are kept here for setting up a new project. Each step is
for the project owner, and deploying needs the owner's approval.

1. **Project.** Create a Firebase project on the Blaze plan (Cloud Functions and Secret Manager
   need it) and set a budget alert. Don't switch this folder to it with `firebase use`: every
   production command below passes `--project <project-id>`, and the local default stays the demo
   project.
2. **Firestore.** Create the database in `us-central1`, the functions' region. The location can't
   be changed later. Start it in production mode, so it denies all client access until the
   committed rules are deployed in step 9.
3. **Web app.** Register a web app in the project settings. Firebase Hosting then serves its
   settings at `/__/firebase/init.json`, which the tester page uses to sign in, so no project
   settings are kept in the code.
4. **Authentication.** Turn on the Email/Password provider, and turn off sign-up in the
   Authentication settings, so nobody can create their own account. An account that isn't in
   `TESTER_UIDS` would get 403 anyway.
5. **Tester account.** In Authentication, add a user with a strong password and note its user
   ID. Share the sign-in privately with the reviewer; it never goes in this repository.
6. **Settings.** Create `functions/.env.<project-id>`. It holds no secrets:

   ```
   APP_URL=<site-url>
   CANDIDATE_NAME=Test Candidate
   TEST_RESERVATIONS=test-1,test-2
   TESTER_UIDS=<tester user ID>
   ```

   `APP_URL` is the site's https address, which magic links point to.

7. **MRG token.** Run `firebase functions:secrets:set FLIGHT_API_TOKEN --project <project-id>`.
   It asks for the value, so the token never appears in a file or your shell history. Only
   `submitFlight` can read it.
8. **Test reservations.** Create each reservation listed in `TEST_RESERVATIONS` with the
   [issue script](#issuing-invitations), using a made-up name, a placeholder email and an arrival
   date months ahead. Ignore the printed links. When the arrival date passes, issue them again
   with a later date.
9. **Deploy.** `npm run build`, then `firebase deploy --project <project-id>`. This deploys the
   site, the functions (built first) and the Firestore rules. On a new project the first deploy
   stops after the functions because there's no cleanup policy for their container images, so the
   site isn't released. Run
   `firebase functions:artifacts:setpolicy --project <project-id> --location us-central1`, then
   deploy again.
10. **Check.** Sign in at `<site-url>/tester`, generate a link and open it.

## Issuing invitations

`functions/src/issue.ts` is an operator tool you run on your own computer. It creates or updates a
simulated reservation and issues one invitation link for it, replacing any link for that
reservation that still works, so only one link works at a time. It prints the link once; only its
hash is stored.

```sh
# Dry run: shows what would happen, writes nothing
npm --prefix functions run issue -- --project <id> --reservation res-2001 --name "Jordan Rivera" --email guest@example.com --arrival 2027-01-10

# Write it and print the link
npm --prefix functions run issue -- --project <id> --reservation res-2001 --name "Jordan Rivera" --email guest@example.com --arrival 2027-01-10 --write

# New link for an existing reservation
npm --prefix functions run issue -- --project <id> --reservation res-2001 --write
```

On Windows, `npm run` passes the options through `cmd.exe`, which turns a name with a space into
`^Jordan^ Rivera^`. Build once with `npm --prefix functions run build`, then run the script with
`node` from the `functions` folder instead:

```sh
node lib/functions/src/issue.js --project <id> --reservation res-2001 --name "Jordan Rivera" --email guest@example.com --arrival 2027-01-10
```

`--name`, `--email` and `--arrival` are needed together to create or update a reservation. Other
options: `--not-eligible` (the guest sees that flight details can't be added) and `--user <id>`
(defaults to `user-<reservation>`).

- **Locally:** use `--project demo-reservation-arrivals` with the emulators running. A `demo-`
  project always goes to the emulator.
- **Production:** needs `APP_URL` in `functions/.env.<project-id>` (an https address), and Google
  credentials for the Admin SDK: install the Google Cloud CLI and run
  `gcloud auth application-default login` with an account that can write to the project. The
  script refuses a real project while `FIRESTORE_EMULATOR_HOST` is set.
- Don't use it on a test reservation while testers have links for it: it replaces every working
  link for that reservation.

The link works like a password: send it privately, and only to its guest.

## Tests

```sh
npm test                          # Angular: the app shell renders
npm --prefix functions test       # server-side unit tests (Vitest)
```

The server-side tests run in about two seconds and need no emulator, secrets or internet access.
None of them can reach MRG.

- `index.spec.ts`: the three functions, called directly with Firestore replaced by an in-memory
  stand-in and MRG and Firebase Auth mocked:
  - checking a link changes nothing, and only a valid link returns the name;
  - a used, replaced, expired, closed or unknown link never reaches MRG;
  - the link is marked used only after `sent`, stays valid after every failure and can be
    retried, and MRG gets exactly the payload;
  - the tester endpoint: the 401 and 403 cases, the request body ignored, a random choice of open
    test reservations only, and the 50-link cap;
  - no link token, hash, MRG token or guest detail is logged.
- `flight.spec.ts`: the shared form rules: each field, date and time limits, flight-number
  format, and building the payload with optional comments.
- `mrg.spec.ts`: how MRG replies are classified, and the request itself against a local stand-in
  server: exact headers and payload, redirects not followed, refused or dropped connections, and
  nothing sensitive logged.
- `invitations.spec.ts`: random tokens, only the hash stored, the 7-day expiry, every link state,
  the eligibility and arrival-date check, and reading the list settings.
- `issue.spec.ts`: the issue script's option checks, and its emulator and production safety
  rules.

The Firebase parts the unit tests stand in for (Firestore queries, the Auth emulator, Hosting
rewrites and the `Authorization` header passing through them) were checked by hand against the
emulators.

## Known limitations

These are deliberate for a demo and can be added later if needed.

- **No email delivery.** Links are shown on the tester page and printed by `seed` and the issue
  script.
- **Simultaneous submissions.** If the same link is submitted twice at the same moment, both can
  reach MRG before either marks it used.
- **The 50-link cap is approximate.** Requests at the same moment can go slightly over it.
- **`problem` outcomes.** The details may have reached MRG, so a retry could send them twice.
- **The emulator doesn't check ID-token signatures.** In production, `verifyIdToken` does.
