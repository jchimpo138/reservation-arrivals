# Setup and operation

How to run this app on your own Firebase project. To try it on your computer, the
[README](../README.md#run-it-locally) is enough.

## Sending from your computer

Create `functions/.secret.local` (git-ignored) containing `FLIGHT_API_TOKEN=<token>`. Every local
submission is then a **real one**.

Without it, don't expect local submissions to succeed. The Functions emulator may also try Google
Secret Manager and get a permission error for the demo project.

Opening a working guest link sends MRG an empty wake-up request, even locally.

## Setting up a Firebase project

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
7. Create each test reservation with the [issue script](#issuing-a-link-yourself), using made-up
   details and an arrival date months ahead. Issue them again when that date passes.
8. Run `firebase deploy --project <project-id>`, which builds the app first. On a new project the
   first deploy stops before releasing the site: run
   `firebase functions:artifacts:setpolicy --project <project-id> --location us-central1`, then
   deploy again.
9. Sign in at `<site-url>/tester`, create a link and open it.

The tester page creates at most about 500 links across `TEST_RESERVATIONS`. Listing new test
reservations starts the count again.

The security headers, including the Content Security Policy, are in
[firebase.json](../firebase.json). Anything new the pages load from another site has to be allowed
there. The policy blocks the Auth emulator, so sign in to the local tester page on port 4300, not 5200.

## Issuing a link yourself

This script creates or updates a reservation and prints one link for it, replacing any link for that
reservation that still works. It's a dry run unless you add `--write`.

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

## Functions and data

| Function            | Path              | What it does                                  |
| ------------------- | ----------------- | --------------------------------------------- |
| `checkInvitation`   | `/api/invitation` | Says what a link can do, and the guest's name |
| `generateMagicLink` | `/api/magic-link` | Creates a link for a signed-in tester         |
| `submitFlight`      | `/api/flight`     | Checks flight details and sends them to MRG   |

Firestore has two collections:

- `reservations/{reservationId}`: `name`, `userId`, `email`, `arrivalDate`, `eligible`
- `invitations/{tokenHash}`: `reservationId`, `expiresAt`, `status` (`active`, `used` or
  `replaced`), and once details are sent with it, `attempts` and `sendingUntil`

A link that can't be used is `invalid`, `used`, `expired`, `replaced` (a newer link was issued) or
`closed` (the reservation isn't eligible, or its arrival date has passed).
