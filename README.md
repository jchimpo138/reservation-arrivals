# Reservation Arrivals

A small demo of MRG's arrival-flight workflow. A guest opens a magic link, sees a personal
welcome and a flight form, and the server forwards what they submit to the MRG flight-info API.
There is no email delivery: reviewers create links on the tester page.

**Live:** <https://mrg-flight-info.web.app> (project `mrg-flight-info`), checked end to end with a
real MRG submission.

## How it works

1. **A tester creates a link.** At `/tester` they sign in and press **Create magic link**. The
   server picks a random open test reservation and returns a link for it.
2. **The guest opens it** (`/invite#<token>`). The page removes the token from the address bar,
   keeps it only in memory and asks the server to check it. A refresh needs the link again.
3. **The guest submits the form.** The server checks the link again, validates the details with the
   same rules as the form ([shared/flight-validation.ts](shared/flight-validation.ts)) and sends
   them to MRG. The link is marked used only when MRG confirms; after a failure the guest can try
   again.

While details are being sent, a second copy of the same link is refused, so a double submission
reaches MRG once. Each link can be sent 20 times in total, so a failing link can't flood MRG.

MRG can take over 10 seconds to start after a quiet spell, so opening a working link wakes it, and
our own server, while the guest fills in the form. Each running copy of the server (at most 5) wakes
MRG at most once every 5 minutes, however many times links are opened.

A link works for 7 days, until details are sent with it. Only the token's hash is stored.
Otherwise the guest sees why it can't be used: `invalid`, `used`, `expired`, `replaced` (a newer
link was issued) or `closed` (reservation not eligible, or arrival date passed).

| MRG reply                       | Outcome        | Link        |
| ------------------------------- | -------------- | ----------- |
| `200` with body `true`          | `sent`         | Marked used |
| `422`                           | `not-accepted` | Stays valid |
| Other `4xx`, or never connected | `not-sent`     | Stays valid |
| Anything else (5xx, timeout, …) | `problem`      | Stays valid |

Only accounts whose user ID is listed in `TESTER_UIDS` can create links, and the server checks
that, not the page. It creates at most 500 links across `TEST_RESERVATIONS`. Listing new test
reservations starts the count again.

Every submission made with a generated link is a **real submission to MRG**, so please don't enter
personal information.

### Architecture

An Angular app on Firebase Hosting, and three Cloud Functions behind Hosting rewrites:

| Function            | Path              | What it does                                  |
| ------------------- | ----------------- | --------------------------------------------- |
| `checkInvitation`   | `/api/invitation` | Says what a link can do, and the guest's name |
| `generateMagicLink` | `/api/magic-link` | Creates a link for a signed-in tester         |
| `submitFlight`      | `/api/flight`     | Checks flight details and sends them to MRG   |

Data is in Firestore. Only the functions can read or write it; the rules refuse everyone else.

- `reservations/{reservationId}`: `name`, `userId`, `email`, `arrivalDate`, `eligible`
- `invitations/{tokenHash}`: `reservationId`, `expiresAt`, `status` (`active`, `used` or
  `replaced`), and once details are sent with it, `attempts` and `sendingUntil`

### Airline and flight number

The airline field suggests common airlines ([src/app/airlines.ts](src/app/airlines.ts)), and guests
can enter any other. If a listed airline's flight number starts with a different code, the form asks
whether it's right. The heads-up won't block sending, because shared flights are sold legitimately
under a partner airline's code. Hawaiian flights can use `AS` with no heads-up, since the airline
merged with Alaska.

These checks cover the format, not whether the flight exists.

## How the MRG endpoint behaves

There is no documentation or test endpoint, so the endpoint was tested directly (December 2026, with
MRG's permission; it is a sandbox). It decides in three steps:

1. **Is it a POST whose JSON body has at least one field?** If not, it replies `200 true` and does
   nothing, without checking the token. That covers every other method (GET, PUT, PATCH, DELETE,
   OPTIONS), an empty `{}` or `[]` body, and a body sent **without a `Content-Type` header**, so a
   client that forgets that header gets "success" while nothing is sent.
2. **Is the `token` header right?** If not: `401`, plain text `Unauthorized`.
3. **Is each of the five required fields "truthy"?** If any isn't: `422` with body `false`.
   Otherwise `200 true`.

"Truthy" is a JavaScript term. In an `if` check, only a few values count as false (they are
"falsy"): a missing field, `null`, `""`, `0`, `false` and `NaN`. Everything else counts as true,
including `"   "`, `"banana"`, `-1`, `{}` and `[]`. The endpoint's check is almost certainly
`if (!body.airline || !body.arrivalDate || …)`, which asks only whether each field holds
_something_, not whether it is the right kind of value. In MySQL terms it is a `NOT NULL` column
with no data type, length limit or `CHECK` constraint, except that `0` and `''` are also refused.

So the endpoint accepted `airline: {}`, `arrivalTime: "banana"`, `arrivalDate: "not a date"`,
`numOfGuests: -1` or `1e308`, and a 33 MB comment, and refused `airline: ""` and `numOfGuests: 0`.
(A truthy check would also refuse a legitimate `0`; here that's harmless, since 0 guests makes no
sense.)

What this means for this app:

- **All real validation is ours.** `validateFlight()` checks types, formats and limits in the form
  and again on the server, because the endpoint won't.
- **The server always sends `Content-Type: application/json`,** so it never gets the empty
  "success" from step 1.
- **`200 true` is only trusted for a full POST.** The only other request this app sends is the empty
  wake-up GET. It carries no token or guest details, and its reply is ignored.

Other observations: every path under `/flightInfoChallenge/…` reaches the same function, and no
other function, test endpoint, dry-run flag or debug header was found. Field names are
case-sensitive. Malformed JSON gets an HTML `400`. No rate limiting showed up. Replies normally
take 0.2–0.4 seconds, but a cold start took 10.6 seconds.

## Run locally

Needs Node.js 22.22.3 or later, Java 25 or later (for the Firestore emulator) and Firebase CLI 16
or later.

```sh
npm install
npm --prefix functions install
npm run build                     # Hosting serves the built app
npm --prefix functions run build
firebase emulators:start --project demo-reservation-arrivals   # UI on 4010
npm --prefix functions run seed   # in a second terminal
npm start                         # live-reload app on http://localhost:4300
```

`seed` empties the emulator, then prints a valid, an expired and a not-eligible guest link, and the
emulator-only tester sign-in for `http://localhost:4300/tester`.

Opening a working guest link sends MRG an empty wake-up GET, even locally. To send to the real MRG
endpoint from your computer, create `functions/.secret.local`
(git-ignored) containing `FLIGHT_API_TOKEN=<token>`. Every local submission is then a real one.
Without it, don't expect local submissions to succeed, and the Functions emulator may try Google
Secret Manager (and get a permission error for the demo project).

## Production setup

Already done for `mrg-flight-info`; kept for setting up a new project. Deploying needs the owner's
approval.

1. Create a Firebase project on the Blaze plan and set a budget alert. Don't `firebase use` it:
   pass `--project <project-id>` instead, so the local default stays the demo project.
2. Create the Firestore database in `us-central1` (it can't be changed later), in production mode.
3. Register a web app, so Hosting serves its settings at `/__/firebase/init.json`.
4. In Authentication, turn on Email/Password, turn off sign-up, and add the tester user with a
   strong password. Share the sign-in privately; it never goes in this repository.
5. Create `functions/.env.<project-id>` (no secrets):

   ```
   APP_URL=<site's https address>
   CANDIDATE_NAME=<your name, as MRG should see it>
   TEST_RESERVATIONS=test-1,test-2
   TESTER_UIDS=<tester user ID>
   ```

6. Run `firebase functions:secrets:set FLIGHT_API_TOKEN --project <project-id>` and paste the MRG
   token when asked.
7. Create each test reservation with the [issue script](#issuing-invitations), using made-up
   details and an arrival date months ahead. Issue them again when that date passes.
8. Run `firebase deploy --project <project-id>`, which builds the app first. On a new project the
   first deploy stops before releasing the site: run
   `firebase functions:artifacts:setpolicy --project <project-id> --location us-central1`, then
   deploy again.
9. Sign in at `<site-url>/tester`, generate a link and open it.

The security headers, including the Content Security Policy, are in [firebase.json](firebase.json).
Anything new the pages load from another site has to be allowed there. The policy blocks the Auth
emulator, so sign in to the local tester page on port 4300, not 5200.

## Issuing invitations

An operator tool that creates or updates a reservation and prints one link for it, replacing any
link for that reservation that still works. `--project` is required, and it's a dry run unless you
add `--write`.

```sh
# From the functions folder, after npm run build
node lib/functions/src/issue.js --project <id> --reservation res-2001 \
  --name "Jordan Rivera" --email guest@example.com --arrival 2027-01-10 --write

# New link for an existing reservation
node lib/functions/src/issue.js --project <id> --reservation res-2001 --write
```

Run it with `node`, as above: on Windows, `npm run issue` mangles names with spaces.

- `--name`, `--email` and `--arrival` go together. Also: `--not-eligible` and `--user <id>`
  (default `user-<reservation>`).
- A `demo-` project always uses the emulator. A real project needs an https `APP_URL` in its `.env`
  file and `gcloud auth application-default login`, and is refused while `FIRESTORE_EMULATOR_HOST`
  is set.
- Don't use it on a test reservation while testers hold links for it.
- The link works like a password: send it privately, and only to its guest.

## Tests

```sh
npm test                          # Angular: the guest and tester pages, with the server mocked
npm --prefix functions test       # server-side unit tests (Vitest)
```

The server tests need no emulator, secrets or internet, and can't reach MRG. Firestore queries,
Auth and Hosting rewrites are stand-ins there, and were checked by hand against the emulators.

## Known limitations

Deliberate for a demo.

- **No email delivery.** Links come from the tester page, `seed` and the issue script.
- **The 500-link cap is approximate** under simultaneous requests.
- **After a `problem` outcome** the details may have arrived, so a retry could send them twice.
- **The emulator doesn't check ID-token signatures.** In production, `verifyIdToken` does.
