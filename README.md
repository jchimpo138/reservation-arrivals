# Reservation Arrivals

A small demo of MRG's arrival-flight workflow. A guest opens a magic link, sees a personal
welcome and a flight form, and the server forwards what they submit to the MRG flight-info API.
There is no email delivery: reviewers create links on the tester page.

**Live:** <https://mrg-flight-info.web.app> (project `mrg-flight-info`), checked end to end with a
real MRG submission.

## How it works

1. **A tester creates a link.** At `/tester` they sign in and press **Generate Magic Link**. The
   server picks a random open test reservation and returns a link for it.
2. **The guest opens it** (`/invite#<token>`). The page removes the token from the address bar,
   keeps it only in memory and asks the server to check it. A refresh needs the link again.
3. **The guest submits the form.** The server checks the link again, validates the details with the
   same rules as the form ([shared/flight.ts](shared/flight.ts)) and sends them to MRG. The link is
   marked used only when MRG confirms; after a failure the guest can try again.

A link works for 7 days, until details are sent with it. Only the token's hash is stored.
Otherwise the guest sees why it can't be used: `invalid`, `used`, `expired`, `replaced` (a newer
link was issued) or `closed` (reservation not eligible, or arrival date passed).

| MRG reply                       | Outcome        | Link        |
| ------------------------------- | -------------- | ----------- |
| `200` with body `true`          | `sent`         | Marked used |
| `422`                           | `not-accepted` | Stays valid |
| Other `4xx`, or never connected | `not-sent`     | Stays valid |
| Anything else (5xx, timeout, …) | `problem`      | Stays valid |

The tester page is not the security boundary; `POST /api/magic-link` is. It needs a Firebase ID
token (401 otherwise) for a user ID listed in `TESTER_UIDS` (403 otherwise), and creates at most
50 links across `TEST_RESERVATIONS`. Listing new test reservations starts the count again.

Every submission made with a generated link is a **real submission to MRG**, so please don't enter
personal information.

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

To send to the real MRG endpoint from your computer, create `functions/.secret.local`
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
   CANDIDATE_NAME=Test Candidate
   TEST_RESERVATIONS=test-1,test-2
   TESTER_UIDS=<tester user ID>
   ```

6. Run `firebase functions:secrets:set FLIGHT_API_TOKEN --project <project-id>` and paste the MRG
   token when asked.
7. Create each test reservation with the [issue script](#issuing-invitations), using made-up
   details and an arrival date months ahead. Issue them again when that date passes.
8. Run `npm run build`, then `firebase deploy --project <project-id>`. On a new project the first
   deploy stops before releasing the site: run
   `firebase functions:artifacts:setpolicy --project <project-id> --location us-central1`, then
   deploy again.
9. Sign in at `<site-url>/tester`, generate a link and open it.

## Issuing invitations

An operator tool that creates or updates a reservation and prints one link for it, replacing any
link for that reservation that still works. It's a dry run unless you add `--write`.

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
- A `demo-` project always uses the emulator. A real project needs `APP_URL` in its `.env` file
  and `gcloud auth application-default login`, and is refused while `FIRESTORE_EMULATOR_HOST` is
  set.
- Don't use it on a test reservation while testers hold links for it.
- The link works like a password: send it privately, and only to its guest.

## Tests

```sh
npm test                          # Angular: app shell, and a second link in the same tab
npm --prefix functions test       # server-side unit tests (Vitest)
```

The server tests need no emulator, secrets or internet, and can't reach MRG. Firestore queries,
Auth and Hosting rewrites are stand-ins there, and were checked by hand against the emulators.

## Known limitations

Deliberate for a demo.

- **No email delivery.** Links come from the tester page, `seed` and the issue script.
- **Simultaneous submissions** of one link can both reach MRG.
- **The 50-link cap is approximate** under simultaneous requests.
- **After a `problem` outcome** the details may have arrived, so a retry could send them twice.
- **The emulator doesn't check ID-token signatures.** In production, `verifyIdToken` does.
