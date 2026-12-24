# Reservation Arrivals

[![Tests](https://github.com/jchimpo138/reservation-arrivals/actions/workflows/tests.yml/badge.svg)](https://github.com/jchimpo138/reservation-arrivals/actions/workflows/tests.yml)

A guest with an upcoming trip opens a personal link, enters their arrival flight, and the details
are sent to the challenge endpoint, the flight-info test API provided for this assignment.

**Live demo:** <https://mrg-flight-info.web.app>

Built with Angular, Firebase Hosting, Cloud Functions, Firestore and Firebase Authentication.
Styled after `mrgvacationpackages.com`: its green, Oswald and Lato.

<!-- prettier-ignore -->
<table>
  <thead>
    <tr>
      <th width="50%" align="center">1. Tester creates a link</th>
      <th width="50%" align="center">2. Guest enters flight</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td width="50%" align="center" valign="top">
        <img src="docs/screenshots/01-tester-link.png" alt="Tester page with generated magic link and database record" width="410">
      </td>
      <td width="50%" align="center" valign="top">
        <img src="docs/screenshots/02-flight-form.png" alt="Guest flight form pre-filled with check-in date" width="410">
      </td>
    </tr>
    <tr>
      <th width="50%" align="center">3. Guest reviews details</th>
      <th width="50%" align="center">4. Details received</th>
    </tr>
    <tr>
      <td width="50%" align="center" valign="top">
        <img src="docs/screenshots/03-review-dialog.png" alt="Check your details review dialog" width="410">
      </td>
      <td width="50%" align="center" valign="top">
        <img src="docs/screenshots/04-confirmation.png" alt="Flight details received confirmation page" width="410">
      </td>
    </tr>
  </tbody>
</table>

## Try it

1. Open the [tester page](https://mrg-flight-info.web.app/tester) and sign in with your
   `@monsterrg.com` Google account, or use the reviewer credentials in the email I sent with this
   repo.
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
The guest's browser never chooses the reservation, and doesn't see its ID until the flight is sent
(the tester page, by contrast, shows the whole record). In production, the real endpoint would take
the reservation ID with the flight, and the CRM would keep the record, so the demo database here
wouldn't be needed.

## How it works

In production, the CRM would hold the reservation and email the guest their link. I don't have
access to it, so a **demo user database** in Firestore stands in for it. It holds what I assume the
CRM knows: 180 made-up customers (name and email address) and their 500 reservations (ID and
check-in date), since a customer can have more than one. Each reservation's flight details are blank
until the form fills them in. A third collection, `invitations`, holds one record per link.

```mermaid
flowchart LR
  tester[Tester page] -->|create a link| server[Cloud Functions]
  guest[Guest page] -->|check the link, send the flight| server
  server <--> db[(Demo user database)]
  secret[Secret Manager] -->|API token| server
  server -->|flight details| challenge[Challenge endpoint]
```

1. **A tester creates a link** (`generateMagicLink`, `/api/magic-link`). The server picks a random
   reservation whose flight is still blank and returns its link, with the record it belongs to
   (name, email, customer and reservation IDs, check-in date). In production the email would go out
   a week before check-in, so the server also sets check-in to a week from now.
2. **The guest opens it** (`checkInvitation`, `/api/invitation`). The server checks the link, and
   the page shows a welcome, the check-in date and the form. A link that is used, expired or
   otherwise closed shows the reason instead.
3. **The guest checks the details and sends them** (`submitFlight`, `/api/flight`). The server
   checks the link and the details again, then calls the challenge endpoint. Only when it confirms
   does the server save the flight with the reservation and mark the link used. The guest sees a
   confirmation they can print.

| Challenge endpoint's reply             | What the guest sees                | Link        |
| -------------------------------------- | ---------------------------------- | ----------- |
| `200` with body `true`                 | Confirmation                       | Marked used |
| `422`                                  | The details weren't accepted       | Stays valid |
| Other `4xx`, or never connected        | The details weren't sent           | Stays valid |
| Anything else, or no reply within 30 s | We can't tell whether they arrived | Stays valid |

While one send is in progress, another from the same link is told the details are already being
sent. After 20 tries the link stops sending and points the guest to their reservation agent. In
both cases the form keeps what the guest typed.

## Security and reliability

- **The API token never reaches the browser.** The form posts to a Cloud Function, which adds the
  token from Google Secret Manager and calls the API.
- **Links stay out of URLs sent to the server, and are stored only as hashes.** The token is in the
  URL fragment (`#token`), which browsers don't send to the server or in `Referer` headers. The page
  removes it from the address bar on load (browser history still has it), keeps it in
  `sessionStorage` for same-tab reloads, and sends it to the API in a JSON request body. Each link
  has 32 random bytes, holds no reservation ID or email address, and is stored only as its SHA-256
  hash.
- **Strict HTTP headers and POST-only endpoints.** `firebase.json` sets a Content Security Policy
  (no inline scripts, `frame-ancestors 'none'`, restricted `connect-src`, plus `apis.google.com` and
  `mrg-flight-info.firebaseapp.com` for Google popup sign-in), `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy` and `Permissions-Policy`. All four functions
  accept only `POST`. `checkInvitation` and `submitFlight` read the link token only from a JSON
  body, so a plain HTML form post can't use a link. `checkTesterAuth` and `generateMagicLink` ignore
  the body and require a Firebase ID token in the `Authorization` header.
- **The server repeats every check.** The form and the server share the same validation rules.
- **Crash-safe double-submit protection and atomic saves.** `submitFlight` claims the link inside a
  Firestore transaction with a 60-second expiry lock (`sendingUntil`), so concurrent copies get
  `409` while a crashed function can't permanently lock out a guest. Saving the flight and marking
  the link `used` happen in one atomic batch.
- **Sends to the API are capped.** Each link gets up to 20 tries at sending (details that fail the
  checks don't count), and at most 500 links can exist, so this app sends the challenge endpoint
  at most 10,000 flights.
- **Only approved testers can create links.** Both `checkTesterAuth` (`/api/tester-auth`) and
  `generateMagicLink` (`/api/magic-link`) verify the Firebase ID token server-side with revocation
  checks (`verifyIdToken(token, true)`) and authorize either a UID in `TESTER_UIDS` or a verified
  Google account (`sign_in_provider === 'google.com'`, `email_verified === true`) on the exact
  `@monsterrg.com` domain. Unauthorized accounts receive `403`, and the tester page immediately signs
  out unauthorized Google accounts and prompts account selection on retry (`prompt: 'select_account'`).
- **Browsers can't touch the database.** Firestore's rules refuse everyone except the server.
- **No tokens or identity details in server logs.** Logs record the reservation ID, the outcome or
  link state, the names of invalid fields, and the challenge endpoint's status and response time.
  They never record link tokens or their hashes, the API token, tester user IDs or email addresses,
  guest names, or the flight details entered.
- **Slow starts are shortened.** The API can take over 10 seconds to wake after a quiet spell, so
  opening a link wakes it (at most once every 5 minutes per instance) while the guest fills in the
  form.
- **Cost is limited, not capped.** Cloud Functions requires the Blaze pay-as-you-go plan.
  `maxInstances: 5` limits how many copies of each function run at once, not how many requests they
  get, and the public endpoints have no per-IP rate limiting, CAPTCHA or App Check, which were left
  out to keep the demo simple. A budget alert on the project is the backstop.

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

## Validation and edge cases

- **Strict payload hygiene (`shared/flight-validation.ts`).** The form and `submitFlight` use the
  same rules, and the server also refuses any property that isn't a flight field. Text is trimmed,
  lengths are capped (`airline` ≤ 60, `comments` ≤ 500, `numOfGuests` 1–99), and blank comments are
  omitted from the payload. The airline refuses control characters, invisible format characters
  (`\p{Cf}`) and lone UTF-16 surrogates. Comments refuse control characters other than tabs and line
  breaks, and lone surrogates (which Firestore can't save), but allow format characters such as the
  joiner inside emoji.
- **Airline and flight number assistance.** The airline box suggests matches from 35 common
  airlines (a combobox: arrow keys move, Tab or Enter picks the highlighted one), and any other
  airline can be typed in. Picking a listed airline pre-fills its IATA code and places the cursor
  after it; a number typed without the code, or a full flight number typed after it (`DLDL1234`),
  is sorted out when the guest leaves the field; spaces and Unicode dashes (`DL 2549`, `DL–2549`)
  normalize to `DL2549`; alphanumeric codes (`B6`, `9W`) are accepted while all-zero numbers are rejected; and a
  non-blocking heads-up flags an airline/code mismatch without blocking codeshare flights.
- **Timezone-safe dates.** Any arrival date that is still "today" somewhere in the world (`UTC-12`)
  through 30 days ahead (`UTC+14`) is accepted, impossible calendar dates (such as Feb 30) are
  rejected, and the review and confirmation summaries format dates in UTC so the guest's browser
  timezone never shifts what they entered.
- **Offline detection.** Sending checks `navigator.onLine` first so an offline guest is told clearly
  nothing was sent, rather than getting an uncertain error.

## Accessibility and UX

- **Keyboard and screen-reader support.** On the guest form, every field has a `<label>`,
  `aria-invalid` and `aria-describedby` (hints and errors). Announcements use `role="status"` and
  `role="alert"`, and on the guest pages focus moves to the new heading when the view changes, or to
  the first invalid field when validation fails.
- **Deliberate review step.** **Review details** opens a native `<dialog>` whose initial focus lands
  on the heading rather than a button, with a 500 ms guard so a double-click on Review can't
  accidentally send unreviewed details.
- **Errors never rely on color alone.** Field errors pair text with a warning icon, and the Review
  button uses `aria-disabled` instead of `disabled` so pressing it still surfaces every missing
  field.
- **Motion, print, mobile and unsaved edits.** Confetti is skipped when `prefers-reduced-motion` is
  set, the confirmation includes a clean `@media print` layout, `beforeunload` warns before leaving
  unsaved form entries, and arrival date and time sit side by side when there's room and stack on
  narrow phones.

## Where things are

| Path        | What it holds                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app`   | The Angular app: `invite-page`, `flight-form` and `tester-page`                                                                                         |
| `shared`    | The flight validation rules, used by the form and the server                                                                                            |
| `functions` | The Cloud Functions (`index.ts`), link rules, the challenge endpoint call (`challenge.ts`) and its local stub, and the `seed` and `load-guests` scripts |
| `scripts`   | `local-setup.mjs`, which `npm run dev` runs to create the local placeholder token file                                                                  |
| `docs`      | [Setting up and running a Firebase project](docs/setup.md) for this app, and the README screenshots                                                     |

## Run it locally

You need Node.js 22.22.3+, 24.15+ or 26+, Java 25 or later, and Firebase CLI 16 or later
(`npm install -g firebase-tools`).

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
- **A tester sign-in** for <http://localhost:4300/tester>, where you can create more links, until
  500 exist. Use port 4300: the Hosting emulator on port 5200 serves the same app with the live
  site's security policy, which blocks sign-in to the Auth emulator.

Page changes reload in the browser. Server changes need `npm run dev` restarted, since it builds the
functions only when it starts (and reseeds the data).

Flights go to a stub of the challenge endpoint (a stand-in that gives set replies) in the
emulator, so no token is needed and nothing reaches the real API. It answers `true`. To see a
failure, put `test:422`, `test:401`, `test:500`, `test:false` or `test:no-reply` in Comments. A
failed send keeps the link working, so one link can try them all. The Emulator UI at
<http://localhost:4010> shows the stored data and the server logs. See [sending from your
computer](docs/setup.md#sending-from-your-computer).

## Deploy your own

[docs/setup.md](docs/setup.md#setting-up-a-firebase-project) covers a Firebase project of your own:
the Blaze plan, a tester account, the API token in Secret Manager, loading the made-up guests (a dry
run unless you add `--write`, and it only adds missing records), and `firebase deploy`. Deployed
functions run on Node.js 24, and the tester page reads the project's Firebase settings from
Hosting, so none are kept in the code.

## Tests

```sh
npm test                       # the pages; watches in a terminal, add -- --no-watch for one run
npm --prefix functions test    # the server
```

Both use stand-ins for the challenge endpoint, so they never call the real API and need no token.
They're unit and component tests: the server tests use an in-memory stand-in for Firestore, and the
page tests run in jsdom. There are no browser end-to-end tests, and nothing tests the Firestore
rules. GitHub Actions runs both suites and both builds on every push.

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
- **A confirmed send might not be saved.** If the challenge endpoint confirms but saving to
  Firestore then fails, the guest still sees the confirmation, without a confirmation number, and is
  told the link may still open the form. The server logs the reservation ID.
- **The demo has 500 links in all.** Nothing deletes links or sent flights (comments included), so
  once 500 links exist the tester page reports that no reservations are available until the
  database is reset.
- **Typed details aren't kept.** A reload in the same tab reopens the form without what was typed,
  after the browser's warning. Closing the tab, or a browser that blocks storage, means opening the
  link again.
- **It needs a current browser.** The pages use the native `<dialog>`, CSS `:has()` and container
  queries.

## Next steps

- **Replace the tester page with the CRM.** Instead of generating links by hand on the tester page,
  the CRM—which already has the guest and reservation—would create each link and email it
  automatically 7 days before the guest's trip.
- **Let guests update their flight details.** The challenge endpoint is receive-only with no
  reservation ID, so submitted flights are read-only here. With a production API that can read and
  update flights by reservation ID, the form could load the saved flight and let the guest edit it
  directly.
- **Let guests ask for a new link.** The guest enters their reservation number, and if it matches,
  a new link goes to the email address on file. The page says the same thing whether or not it
  matched, so it can't be used to find reservations or email addresses. This covers lost or expired
  links and pairs with flight updates above.
