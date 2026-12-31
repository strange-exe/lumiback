# Lumiback

Campus outing log with consent-based location sharing for Graphic Era University students.

- **Backend:** FastAPI, PostgreSQL (Supabase), WebSockets
- **Web:** Next.js 16, Tailwind CSS v4 (see `apps/web/README.md`)
- **Mobile:** Android app, Expo SDK 57 + expo-router (`apps/mobile`)

## Principles

Location sharing is always visible to the sharer, revocable in one tap, time-limited by default,
and enabled only by the student. There is no covert mode.

| Safeguard | How the backend enforces it |
|---|---|
| Two-sided consent | Viewers are the sharer's accepted contacts, or code holders the sharer approves |
| One-tap stop | Ends the session, deletes the location, and closes viewer streams immediately |
| Time-limited | Every session has `ends_at`; access is checked against it on every read and send |
| Data minimization | Only the latest location is stored, and it is deleted when the session ends |
| Transparency | Every viewer's visit is recorded in an access log visible only to the sharer |
| Codes | Single-use, ~10 minutes, ~50 bits, stored as HMAC, attempts rate-limited |
| Real students | Only verified `@geu.ac.in` addresses can register or be added as contacts |

The Android app shares location through a foreground service with a visible notification, so it
needs only while-in-use location permission, never background location.

## API overview

A summary by area. The running API's OpenAPI docs (FastAPI's `/docs`) are the full reference.

| Area | Endpoints |
|---|---|
| Sign-up and sign-in | `POST /auth/register` `/auth/verify-email` `/auth/resend-verification` `/auth/login` `/auth/refresh` `/auth/logout`, `GET /auth/me` |
| Passwords | `POST /auth/forgot-password` `/auth/password-link` `/auth/set-password` `/auth/change-password` |
| Account | `GET /auth/devices`, `DELETE /auth/devices/{id}`, `POST /auth/devices/sign-out-others` `/auth/delete-account`; `GET /profile` `/profile/export`, `PATCH /profile`; `GET /hostels` |
| Contacts | `POST /contacts`, `GET /contacts`, `POST /contacts/{id}/accept`, `DELETE /contacts/{id}` |
| Sessions | `POST /sessions`, `GET /sessions/mine` `/sessions/watching` `/sessions/{id}`, `POST /sessions/{id}/stop` |
| Viewers | `POST /sessions/{id}/codes` `/codes/redeem` `/sessions/{id}/viewers/{vid}/approve` `/sessions/{id}/viewers/{vid}/revoke` |
| Location | `PUT /sessions/{id}/location`, `GET /sessions/{id}/location` `/sessions/{id}/access-log` |
| Outings | `POST /outings`, `GET /outings` `/outings/current` `/outings/summary`, `POST /outings/current/return` `/outings/current/late-reply` `/outings/{id}/correction` |
| Outing requests | `GET /outings/request`, `POST /outings/request`, `DELETE /outings/request/{id}` |
| Home leave | `GET /leave`, `POST /leave`, `DELETE /leave/{id}`, `POST /leave/{id}/start`. Off by default: while it is off (Settings), `POST /leave` answers 409, and leave already booked or waiting stays readable, cancellable and startable |
| Hostel board | `GET /board`, `POST /board/seen` (what the hostel office posted for the student's hostel) |
| Live | `WS /ws`: authenticate in the first message, then subscribe to session ids |
| Gates | `GET /campus`, `POST /gates/scan` (students tap out / in), `GET /kiosk/qr` (gate tablet, `X-Kiosk-Token`), `POST /kiosk/pair` (a gate tablet trades an admin's pairing code for its kiosk token) |
| Devices | `POST /devices/push-token` `/devices/push-token/remove` |
| Error reports | `POST /errors` (the website and app report a crash), `GET /errors` (developers only) |
| Admin: monitoring | `GET /admin/overview` `/admin/outings` `/admin/outings.csv` `/admin/late-today` `/admin/scans` `/admin/escalations`, `POST /admin/escalations/{id}/resolve`, `GET /admin/reports` `/admin/reports.csv`, `GET /admin/audit` (admins) |
| Admin: a student's record | `GET /admin/students/{id}` `/admin/students/{id}/outings` `/admin/students/{id}/requests` `/admin/students/{id}/leave` `/admin/students/{id}/scans` |
| Admin: home leave | `GET /admin/leave` `/admin/leave/past` `/admin/leave/register.csv` (each takes `hostel_id`), `POST /admin/leave/{id}/decision` `/admin/leave/{id}/end-day`. They keep working while home leave is switched off |
| Admin: hostel board | `GET /admin/board` `/admin/board/reach` `/admin/board/draft`, `POST /admin/board` `/admin/board/{id}/withdraw` |
| Admin: gates, settings | `/admin/gates` (list, create, edit, delete), `POST /admin/gates/{id}/kiosk-token` `/admin/gates/{id}/pairing-code`, `GET`/`PUT /admin/settings` |
| Admin: people | `GET /admin/users` `/admin/students`, `POST /admin/people` `/admin/students/import` `/admin/students/{id}/hostel` `/admin/users/{id}/role` `/admin/users/{id}/active` `/admin/users/{id}/password-link`, `PATCH /admin/users/{id}`, `DELETE /admin/users/{id}/invite` |
| Admin: rules | `/admin/rule-sets` (list, create, edit, delete, `POST .../{id}/default`), `/admin/hostels` (list, create, edit, delete, `GET /admin/my-hostels`, `PATCH .../{id}/contact`), `/admin/holidays` (`GET`, `PUT`/`DELETE .../{day}`) |
| Admin: decisions | `GET /admin/requests` `/admin/corrections`, `POST /admin/requests/{id}/decision` `/admin/corrections/{id}/decision` `/admin/outings/{id}/correction` |
| Developers | `GET /meta/status` (API version, deployed commit, database migration vs. head; developers only) |

Access tokens last 15 minutes; refresh tokens rotate on every use. Guests send their token in the
`X-Guest-Token` header. Outing times are returned in IST (`+05:30`); outing status (out, overdue,
returned) is computed when read.

### API version

The API's version is `version` in `backend/pyproject.toml`, and `GET /meta/status` reports it
beside the deployed commit. It counts the API's changes the way the app's version counts releases:
`1.MINOR.PATCH`.

- A change that adds something (a route, a field, a notice, a new rule) raises `MINOR` by one and
  sets `PATCH` to 0.
- Any other change to `backend/app` or `backend/migrations` (a fix, a limit, a speed-up) raises
  `PATCH` by one.
- Changes to tests, tooling or locked dependencies alone leave it as it is.

Change the number in the commit that changes the API, then run `uv lock` in `backend/` so
`uv.lock` carries it too. A pull request that changes `backend/app` or `backend/migrations` and
leaves the number as it was fails the backend workflow's `version` job; a push straight to `main`
is not checked.

The count behind 1.61.19 (31 December 2026): 37 database migrations existed when this
repository's history starts (27 November 2026), the only record left of the earlier work, and each
counts as one addition. The 24 additions made since bring `MINOR` to 61, and 19 other changes have
followed the last of them.

## App updates

JavaScript-only changes reach installed apps over the air. `runtimeVersion` uses Expo's
`fingerprint` policy, so an update never reaches a build it isn't compatible with. When native code
changes, installed apps learn about the new build from `apps/web/public/app/android.json` and offer
the download. Each build ships three APKs: 64-bit ARM (the default), 32-bit ARM, and a universal
one. Phones pick the APK for their processor. The version people see comes from
`apps/mobile/src/updates/changelog.json`.

To release a new build:

1. Set `version` in `apps/mobile/app.json` to the release's version, in the last native change
   before the runtime is computed. Android shows it as the app's version in Settings and in the
   installer. It is part of the runtime fingerprint, so leave it alone between builds. Until the
   build is listed (step 2), number every over-the-air release below it: the build's own entry
   takes exactly this version, and changing `version` afterwards changes the runtime again. A
   mobile test fails if a release takes it first.
2. Add its runtime (`npx expo-updates fingerprint:generate --platform android` in `apps/mobile`) to
   `NATIVE_BUILDS` in `src/updates/changelog.ts`, and a `changelog.json` entry whose summary starts
   `Install build N:`. That entry becomes the release's title and notes.
3. Push to main. Once the mobile checks pass, the **android release** workflow builds on EAS,
   checks the APKs (signing key, version code, processor), publishes the GitHub release `build-N`
   and points `android.json` at it. On pushes that list no new build it stops after one check.
   It can also be run by hand from the Actions tab. EAS deletes these builds' files after about
   two weeks, so the release happens in the same run as the build.

The workflow needs two secrets of the `release` environment, which every one of its jobs names:
`EXPO_TOKEN` (an Expo robot token) and `GOOGLE_SERVICES_JSON_BASE64`
(`apps/mobile/google-services.json`, base64-encoded, unchanged byte for byte, because it is part of
the runtime fingerprint). With a third, `RELEASE_TOKEN` (a fine-grained token with Contents and
Workflows read and write on this repository), releases and feed commits are made under that token's
owner instead of `github-actions`. An optional repository variable (not a secret), `EAS_ROBOT_ID`,
holds the Expo robot's account id: when it is set, the workflow publishes only builds that robot
started, and refuses a build anyone else started.

On pull requests, the mobile checks compare the runtime fingerprint with the base branch. A pull
request that moves it without adding a runtime to `NATIVE_BUILDS` fails, because installed apps
could not receive an update made from it. That comparison runs without `google-services.json`, so
the hashes it prints are not the runtime of a real build.

## Develop

The website's steps are in `apps/web/README.md`. To report a security problem, see `SECURITY.md`.

**API** (in `backend`; needs [uv](https://docs.astral.sh/uv/) and a local PostgreSQL):

```bash
cp .env.example .env                 # fill in what it lists; it explains each value
uv sync --locked
uv run alembic upgrade head          # migrates DATABASE_URL
uv run uvicorn app.main:create_app --factory --reload --port 8000
```

Checks, as CI runs them:

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest -n auto
```

The tests drop and recreate the schema of `TEST_DATABASE_URL`, so they refuse anything but a local
database whose name ends in `_test`. `-n auto` runs one worker per core, each on a database of its
own that it creates beside that one (`outing_gw0_test` and so on, so the role needs `CREATEDB`);
plain `uv run pytest` runs on one worker and creates nothing.

**Android app** (in `apps/mobile`):

```bash
cp .env.example .env                 # EXPO_PUBLIC_API_URL: the API this build talks to
npm ci
npm start                            # expo start --dev-client
```

`npm start` serves a development build of the app, not Expo Go. Without
`apps/mobile/google-services.json` the app uses local notifications only.

Checks, as CI runs them:

```bash
npm run lint
npm run typecheck
npm test
python3 -m unittest discover -s scripts/release
npm run format:check
```

## Hosting

The API and the website run as two free Render web services. Cloudflare serves
`lumiback.abhinesh.codes` in front of the website, and Supabase hosts the database. The browser
only talks to the website, which talks to the API server-side.

- **Single instance.** Live updates and token-refresh de-duplication are in-process, so each
  service runs as one instance.
- **Free-plan sleep.** Render spins a free service down after 15 minutes without traffic, and
  wakes it in about a minute. The late-alert sweep runs inside the API, so it pauses while the API
  sleeps. Supabase pauses a free project after about a week of low activity.
- **Waking page.** A second Cloudflare Worker (`infra/web-wake`) sits on the route
  `lumiback.abhinesh.codes/*`. It passes every request through, and when a page request gets no
  answer within 8 seconds or a server error, it shows Lumiback's own "Starting Lumiback" page,
  which reloads once the site is up, instead of Render's loading page or Cloudflare's error 524.
  It stores nothing and has no secrets. Deploy it with `npx wrangler deploy` from its folder.
- **Gate links open the app.** Android opens `https://lumiback.abhinesh.codes/g/...` in the app
  only after it has read `/.well-known/assetlinks.json` from the site and found the app's signing
  certificate in it. Android 14 and older read it once, when the app is installed or updated, so
  the waking Worker answers that path itself and a sleeping site can't fail the check. The
  website carries the same file (`apps/web/public/.well-known/assetlinks.json`); tests keep the
  two copies equal. A build signed with a new certificate needs its SHA-256 fingerprint in both,
  deployed, before anyone installs it.
- **Keep-awake.** A Cloudflare Worker cron (`infra/support-email`) pings each service every 10
  minutes inside its own IST window. The API's ping runs `SELECT 1`, which also keeps Supabase
  active. Both services share Render's 750 free hours a month, and running out suspends both, so
  the windows are sized for a 31-day month:

  | Service | Window (IST) | Hours a month |
  |---|---|---|
  | API | 09:30–22:00 | ~396 |
  | Website | 17:00–22:00 | ~163 |
  | Left for visits outside the windows | | ~190 |

- **Health alerts.** `GET /health` answers `{"status": "ok", "sweep": "ok"}`; `sweep` turns
  `stale` when the background sweep (late alerts, escalations, expiry) hasn't finished for 3
  intervals (90 s). It stays 200 when only the sweep is stale, so Render's health check doesn't
  restart the API in a loop. The same Worker emails the support inbox (`FORWARD_TO`, through
  Resend) when a ping inside a window finds a service down or the sweep stale. It keeps no state,
  so it only emails on the runs at :00 and :30: at most 2 emails an hour while a problem lasts.
  The first ping of each window only wakes the service and never alerts.
- **Email.** Mail goes through Resend's HTTPS API, because Render's free plan blocks SMTP ports.
- **Support address.** `support@lumiback.abhinesh.codes` uses Cloudflare Email Routing. The same
  Worker forwards each message to an inbox and sends one automatic acknowledgement. It never
  answers bounces, mailing lists or other auto-replies.

Moving off the free plan or to another host needs no code changes.
