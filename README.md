# Reservation Arrivals

A guest with an upcoming trip opens a personal link, enters their arrival flight, and the details
are sent to the Monster Reservations Group (MRG) flight-info API.

**Live demo:** <https://mrg-flight-info.web.app>

Built with Angular, Firebase Hosting, Cloud Functions, Firestore and Firebase Authentication.

## Try it

1. Open the [tester page](https://mrg-flight-info.web.app/tester) and sign in. The sign-in is shared
   privately.
2. Press **Create magic link** and open the link. This stands in for the email a guest would get.
3. Fill in the flight form and send it.

Each submission is really sent to the MRG API, so please don't enter personal information.

## Why a magic link instead of an account?

I first built a version with full guest accounts. But MRG already knows the guest and has their
email address, so an account adds steps without adding much proof of who they are. A link to a
one-time form fits the real workflow better.

The tradeoff is that anyone holding the link can use it. On a shared computer, that includes anyone
who finds the link in the browser's history. So each link expires after 7 days, works for one
successful submission, and shows only the guest's name.

## How it works

```mermaid
flowchart LR
  tester[Tester page] -->|create a link| server[Cloud Functions]
  guest[Guest page] -->|check the link, send the flight| server
  server <--> db[(Firestore)]
  secret[Secret Manager] -->|API token| server
  server -->|flight details| mrg[MRG API]
```

1. **A tester creates a link.** The server picks a random test reservation and returns its link.
2. **The guest opens it.** The server checks the link, and the page shows a welcome and the form. A
   link that is used, expired or otherwise closed shows the reason instead.
3. **The guest sends the form.** The server checks the link and the details again, then calls the
   MRG API. The link is marked used only when MRG confirms.

| MRG reply                       | What the guest sees                | Link        |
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

## Where things are

| Path        | What it holds                                                                     |
| ----------- | --------------------------------------------------------------------------------- |
| `src/app`   | The Angular app: `invite-page`, `flight-form` and `tester-page`                   |
| `shared`    | The flight validation rules, used by the form and the server                      |
| `functions` | The three Cloud Functions (`index.ts`), link rules and the call to MRG (`mrg.ts`) |
| `docs`      | [Setting up and running a Firebase project](docs/setup.md) for this app           |

## Run it locally

You need Node.js 22.22.3+, 24.15+ or 26+, Java 25 or later, and Firebase CLI 16 or later.

```sh
npm install
npm --prefix functions install
npm run build
npm --prefix functions run build
firebase emulators:start --project demo-reservation-arrivals
```

Then, in two more terminals:

```sh
npm --prefix functions run seed   # prints guest links and a local tester sign-in
npm start                         # http://localhost:4300
```

You can create and open links without the API token, but sending a flight needs it. See
[sending from your computer](docs/setup.md#sending-from-your-computer).

## Tests

```sh
npm test                       # the pages
npm --prefix functions test    # the server
```

Both use stand-ins for MRG, so they never call the real API and need no token.

## Known limitations

- **No email is sent.** The tester page stands in for it.
- **A retry can send details twice.** If the API doesn't reply clearly, the first try may have
  arrived, and the API has no way to check.
- **Flights aren't looked up.** The form checks the format, and points out when a flight number
  doesn't match the airline, but not whether the flight exists.
- **A sent flight can't be changed here.** The guest would contact their reservation agent.
