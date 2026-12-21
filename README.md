# Reservation Arrivals

[![Tests](https://github.com/jchimpo138/reservation-arrivals/actions/workflows/tests.yml/badge.svg)](https://github.com/jchimpo138/reservation-arrivals/actions/workflows/tests.yml)

A guest with an upcoming trip opens a personal link, enters their arrival flight, and the details
are sent to the challenge endpoint, the flight-info test API provided for this assignment.

**Live demo:** <https://mrg-flight-info.web.app>

Built with Angular, Firebase Hosting, Cloud Functions, Firestore and Firebase Authentication.
Styled after `mrgvacationpackages.com`: its green, Oswald and Lato.

<!-- prettier-ignore -->
| 1. Tester creates a link | 2. Guest enters flight |
| :---: | :---: |
| ![Tester page with generated magic link and database record](docs/screenshots/01-tester-link.png) | ![Guest flight form pre-filled with check-in date](docs/screenshots/02-flight-form.png) |
| **3. Guest reviews details** | **4. Confirmation saved** |
| ![Check your details review dialog](docs/screenshots/03-review-dialog.png) | ![Flight details received confirmation page](docs/screenshots/04-confirmation.png) |

## Try it

1. Open the [tester page](https://mrg-flight-info.web.app/tester) and sign in. The sign-in is in the
   email I sent with this repo.
2. Press **Create magic link** and open the link. This stands in for the email a guest would get.
3. Fill in the flight form, check the details and send them.

Each submission is really sent to the challenge endpoint and saved in the demo user database, so
please don't enter personal information.

## Why a magic link instead of an account?

I first built a version with full guest accounts. But Monster Reservations' CRM would already know
the guest and have their email address, so an account adds steps without adding much proof of who
they are. A link to a one-time form fits the real workflow better.

The tradeoff is that anyone holding the link can use it—including someone on a shared computer who
finds it in browser history. So each link works for one successful submission and stops working
after check-in day. Because the link goes out 7 days before an international trip for resort pickup,
it opens to the guest's name, their check-in date, and `arrivalDate` pre-filled from check-in (with
a gentle heads-up if they pick another day, such as a flight landing after midnight).

The challenge payload has no guest or booking ID, so the details alone can't say whose pickup they're
for. The link supplies that: it belongs to one reservation, and the server saves the flight there.
The browser never chooses or sees which reservation it is until the flight is sent. In production,
the real endpoint would take the reservation ID with the flight, and the CRM would keep the record,
so the demo database here wouldn't be needed.

## How it works

In production, the CRM would hold the reservation and email the guest their link. I don't have
access to it, so a **demo user database** in Firestore stands in for it. It holds what I assume the
CRM knows: 180 made-up customers (name and email address) and their 500 reservations (ID and
check-in date), since a customer can have more than one. Each reservation's flight details are blank
until the form fills them in.

```mermaid
flowchart LR
  tester[Tester page] -->|create a link| server[Cloud Functions]
  guest[Guest page] -->|check the link, send the flight| server
  server <--> db[(Demo user database)]
  secret[Secret Manager] -->|API token| server
  server -->|flight details| challenge[Challenge endpoint]
```

1. **A tester creates a link.** The server picks a random reservation whose flight is still blank
   and returns its link. In production the email would go out a week before check-in, so the server
   also sets check-in to a week from now.
2. **The guest opens it.** The server checks the link, and the page shows a welcome, the check-in
   date and the form. A link that is used, expired or otherwise closed shows the reason instead.
3. **The guest checks the details and sends them.** The server checks the link and the details
   again, then calls the challenge endpoint. Only when it confirms does the server save the flight
   with the reservation and mark the link used. The guest sees a confirmation they can print.

| Challenge endpoint's reply      | What the guest sees                | Link        |
| ------------------------------- | ---------------------------------- | ----------- |
| `200` with body `true`          | Confirmation                       | Marked used |
| `422`                           | The details weren't accepted       | Stays valid |
| Other `4xx`, or never connected | The details weren't sent           | Stays valid |
| Anything else, such as no reply | We can't tell whether they arrived | Stays valid |

## Security and reliability

- **The API token never reaches the browser.** The form posts to a Cloud Function, which adds the
  token from Google Secret Manager and calls the API.
- **Links are stored only as hashes.** Each has 32 random bytes and no reservation ID or email
  address in it, so reading the database doesn't reveal a working link.
- **The server repeats every check.** The form and the server share the same validation rules.
- **Double submissions are blocked.** While details are being sent, another copy of the same link is
  refused.
- **The API is protected from floods.** Each link gets up to 20 tries at sending.
- **Only approved testers can create links.** The server checks the account, not just the page.
- **Browsers can't touch the database.** Firestore's rules refuse everyone except the server.
- **Slow starts are shortened.** The API can take over 10 seconds to wake after a quiet spell, so
  opening a link wakes it while the guest fills in the form.
- **Bounded Blaze cost.** Firebase Hosting and Firestore fit within free-tier limits; Cloud
  Functions requires the Blaze pay-as-you-go plan, so `maxInstances: 5`, a 500-link cap, and a
  20-try limit per link keep demo usage bounded.

## Where the token lives

- **Not hardcoded, and not in Angular's `environment.ts`:** Anything in the frontend bundle is
  visible to every browser, so the Angular app never sees the API token.
- **Stored in Google Secret Manager:** `FLIGHT_API_TOKEN` is bound via `defineSecret` only to
  `submitFlight`, which attaches it server-side when forwarding the validated payload.
- **No file in this repository contains the token.** `functions/.env.*` hold only non-secret
  settings (`APP_URL`, `CANDIDATE_NAME`, `TESTER_UIDS`, and locally `CHALLENGE_URL`). Firebase's
  emulator needs a git-ignored `functions/.secret.local` to start; `npm run dev` creates it with a
  placeholder (`local-placeholder-not-a-token`) that only goes to the local stub.

## What the challenge endpoint actually does

Testing the challenge endpoint directly showed that it returns `200` with body `true` for a `GET`,
an empty body, or a request missing `Content-Type: application/json`, so the app can’t treat
`true` on its own as proof the details were received. Only a `POST` with `Content-Type:
application/json` and a non-empty body checks the token (`401`) and the required fields (`422` when
one is missing, empty or `0`).

Because of that, `submitFlight` sends a `POST` with `Content-Type: application/json` and a full
validated `FlightInfoPayload`, disables redirects (`redirect: 'manual'`, since a followed redirect
turns a `POST` into a `GET`), and only marks a link used on an exact `200` + `true` reply.

## Where things are

| Path        | What it holds                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------- |
| `src/app`   | The Angular app: `invite-page`, `flight-form` and `tester-page`                                               |
| `shared`    | The flight validation rules, used by the form and the server                                                  |
| `functions` | The Cloud Functions (`index.ts`), link rules, the challenge endpoint call (`challenge.ts`) and its local stub |
| `scripts`   | `local-setup.mjs`, which `npm run dev` runs to create the local placeholder token file                        |
| `docs`      | [Setting up and running a Firebase project](docs/setup.md) for this app, and the README screenshots           |

## Run it locally

You need Node.js 22.22.3+, 24.15+ or 26+, Java 25 or later, and Firebase CLI 16 or later.

```sh
npm install   # also installs the server's packages in functions/
npm run dev
```

`npm run dev` builds everything, starts the emulators, fills them with made-up guests and serves
the app at <http://localhost:4300>, all in one terminal. Ctrl+C stops it all. (On Windows, the
terminal may then close by itself; that's harmless, since everything has already stopped.) It
prints:

- **Guest links:** Ctrl+click the one marked "ready to use" to open the form. The others show an
  expired and a closed link.
- **A tester sign-in** for <http://localhost:4300/tester>, where you can create more links (up to
  500).

Flights go to a stub of the challenge endpoint (a stand-in that gives set replies) in the
emulator, so no token is needed and nothing reaches the real API. It answers `true`. To see a
failure, put `test:422`, `test:401`, `test:500`, `test:false` or `test:no-reply` in Comments. A
failed send keeps the link working, so one link can try them all. The Emulator UI at
<http://localhost:4010> shows the stored data and the server logs. See [sending from your
computer](docs/setup.md#sending-from-your-computer).

## Tests

```sh
npm test                       # the pages
npm --prefix functions test    # the server
```

Both use stand-ins for the challenge endpoint, so they never call the real API and need no token.

## Known limitations

- **The confirmation number is ours.** The server creates it after the challenge endpoint confirms,
  and saves it with the flight, standing in for the one a real CRM would issue. The challenge
  endpoint only replies `true`, and never receives the number.
- **No email is sent.** The tester page stands in for it.
- **A retry can send details twice.** If the API doesn't reply clearly, the first try may have
  arrived, and the API has no way to check.
- **A lost reply can look like someone else used the link.** If the guest's connection drops after
  the details arrive, they're asked to try again, and the retry is told the link was already used.
  With the reservation ID in the payload, the real endpoint could confirm it was the guest's own
  flight.
- **Flights aren't looked up.** The form checks the format, and points out when a flight number
  doesn't match the airline, but not whether the flight exists.
- **A sent flight can't be changed here.** The guest would contact their reservation agent.

## Next steps

- **Send links from Monster Reservations' CRM.** It already has the guest and their reservation, so
  it would create each link and email it 7 days before check-in, replacing the tester page.
- **Let guests ask for a new link.** The guest enters their reservation number, and if it matches,
  a new link goes to the email address on file. The page says the same thing whether or not it
  matched, so it can't be used to find reservations or email addresses. This covers a lost or
  expired link, and lets a guest update a flight they already sent.
