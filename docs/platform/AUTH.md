# Authentication

Clerk is replacing Better Auth as ParkSmart's identity provider, in three steps:

| Step | Backend | Frontend | Production sign-in |
|---|---|---|---|
| Phase 4 | accepts Clerk tokens **and** Better Auth cookies, on every route and the Socket.IO handshake | Better Auth | Better Auth, unchanged |
| Phase 5 (now) | both | Clerk when the build has `VITE_CLERK_PUBLISHABLE_KEY`, otherwise Better Auth | Better Auth until Clerk production is set up |
| End of Phase 5 | Better Auth removed | Clerk | Clerk |

Better Auth must be gone before **2026-12-31**, when its audit and Trivy allow-list entries expire (tracked in issue #24).

MongoDB stays the authority on **role** and **status**. Clerk supplies identity: who someone is, their email and its verification, their name and phone. Clerk's `publicMetadata` mirrors role and onboarding state for UI routing. The backend never reads it back for authorisation.

## How a request is authenticated

`protect` (`middleware/authMiddleware.js`) checks requests in this order:

1. When Clerk is switched on and there is an `Authorization: Bearer <token>` header, **only Clerk** decides. A valid session token is resolved to the ParkSmart user. Any other token is a 401, and there's no fallback to a cookie. Sessions that are still `pending` (sign-up tasks open) count as signed out.
2. Otherwise Better Auth's session cookie decides, exactly as before Phase 4.

With `CLERK_ENABLED=false` (production today), Bearer headers are ignored, and nothing about sign-in changes.

Routes keep their guards: `requirePermission(…)` is now `authorize({ permissions: [...] })`, and `authorize({ roles, permissions })` is available for new routes. Both read the role from MongoDB, never from Clerk's metadata. `tests/clerkRoutes.integration.test.js` checks every role against the protected routes, signed in with Clerk.

Tokens are checked with `verifyToken` from `@clerk/express`, with `authorizedParties` set to the frontend origins. If `CLERK_JWT_KEY` is set, no network call is needed; otherwise Clerk's JWKS is fetched and cached. The API doesn't mount `clerkMiddleware()`. The frontend is on a different origin and sends a Bearer token, so there's no `__session` cookie to handshake. One `verifySessionToken` call then serves HTTP and the Socket.IO handshake (4B) alike. `requireAuth()` isn't used: it redirects, and Clerk now marks it deprecated.

## `GET /api/v1/me`

This is the profile the frontend routes on from Phase 5. It's built from MongoDB only:

```json
{
  "user": { "id", "email", "name", "phone", "role", "status": "active|suspended", "emailVerified",
            "onboarding": { "intendedRole": "customer|vendor", "state": "complete|vendor_applicant" } },
  "signedInWith": "clerk|better-auth",
  "permissions": ["parking:read", "…"],
  "vendor": null | { "verificationStatus", "vendorStatus", "approved",
                     "verification": null | { "overallStatus", "bankStatus", "payoutEligible" } }
}
```

`payoutEligible` is the existing rule, unchanged: `overallStatus === VERIFIED && bankStatus === VERIFIED`. Suspended accounts get 403. `/api/me` is the deprecated alias.

## Socket.IO

A browser can't set headers on a WebSocket. So with Clerk on, the client sends its token in the handshake as `io(url, { auth: { token } })`, and only Clerk decides, as for HTTP. Without a token, Better Auth's cookie on the handshake decides, as before.

The server, not the client, puts each socket in two rooms: `user:<id>` and `role:<role>`. `availability:changed` is still broadcast to every signed-in socket, so nothing about live availability changes.

What goes to whom (`backend/services/realtimeEvents.js`):

| Event | Sent to | Payload |
|---|---|---|
| `availability:changed` | every signed-in socket | `{ locationId, vehicleType }` |
| `slot:updated` | every signed-in socket | `{ slotId, locationId, status }`, never the booking on the slot |
| `booking:changed` | `user:<booking owner>`, `role:admin`, `role:super_admin` | `{ bookingId, locationId, status }` |

Anything broadcast to every socket must be safe for any signed-in user to see: no booking details and no one else's ids. Slot responses (`GET /api/v1/slots`, `/slots/nearby`, `/slots/:id`) leave out the booking on a slot too; bookings are read through the bookings API. `tests/slotPrivacy.integration.test.js` covers both.

## Role changes stay in step

MongoDB changes first. Then `auth/identitySync.js` updates Better Auth's copy of the role (while Better Auth exists) and Clerk's `publicMetadata`. Both writes happen on the server, so an admin signed in either way can manage accounts signed in either way. This applies to:

- the admin UI's role change: it works for Clerk-only users, and no longer needs the admin's Better Auth cookie;
- vendor approval: it also ends the `vendor_applicant` onboarding state;
- vendor rejection and suspension.

A Clerk user's profile edits go to MongoDB only; there's no Better Auth session to update.

## Provisioning

`src/platform/auth/provisioning.js` finds or creates the ParkSmart user for a Clerk user:

- **Already linked** (`users.clerkId`): one indexed MongoDB read per request. Clerk's API is not called.
- **First request**: the user is fetched from Clerk.
  - If an account with the same email exists (from Better Auth), it is **linked**, but only when Clerk has verified the email, and only if that account isn't linked to another Clerk user. The account keeps its role.
  - Otherwise a new user is created.
- **Races**: simultaneous first requests create one user. The unique `clerkId` and `email` indexes decide, and the losers read the winner's row.
- **Sign-up intent**: the frontend passes `unsafeMetadata.intendedRole`. It's written by the browser, so only `customer` and `vendor` are honoured; anything else, admin roles included, becomes `customer`.
- **Vendor sign-ups**: someone who picks "I operate parking" starts as `role: customer` with `onboarding: { intendedRole: 'vendor', state: 'vendor_applicant' }`. That keeps today's rule: only an admin's approval makes a `vendor`, and vendor tools need an approved, active vendor profile.
- **Admin roles** are granted only by `npm run admin:grant` (below) or by a super-admin.
- **After a user is created or linked**, `{ role, onboardingState, intendedRole }` is written to Clerk's `publicMetadata`. If that write fails it's logged, not retried inline: MongoDB already holds the truth.
- **Status**: `user.status` is `active` or `suspended`, derived from `isActive`. A suspended account gets 403.

Clerk sign-ups may have no phone number, so `phone` is required only for accounts without a `clerkId`.

## Webhook: `POST /api/v1/webhooks/clerk`

Subscribe it to `user.created`, `user.updated` and `user.deleted`.

- **Signature**: Clerk's `verifyWebhook` (Svix / Standard Webhooks) checks the **raw body**. The route is mounted with `express.raw()` before the JSON parser.
  - A wrong or missing signature is a 400.
  - So is a timestamp more than five minutes off, which blocks replays.
  - Without `CLERK_WEBHOOK_SIGNING_SECRET`, or with Clerk off, the route answers 503.
- **At least once**: each `svix-id` is stored in `clerkwebhookevents` before the event is applied. A repeated delivery is acknowledged with `duplicate: true` and skipped. If applying fails, the row is removed and the 5xx makes Svix retry. Rows expire after 30 days.
- **Out of order**: updates carry Clerk's `updated_at`, and data older than what's stored is ignored. Updates never change role, onboarding or status.
- **Deletes**: `user.deleted` deactivates the account (`isActive: false`, `clerkDeletedAt`) and keeps the row, because bookings and the ledger reference it. A late update never reactivates it.
- **Identity conflicts** (an unverified email matching an existing account) are acknowledged with `skipped: true` and logged, because retrying can't fix them.
- Other event types are acknowledged with `ignored`.

## Operations scripts

Both are dry runs unless given `--apply --confirm-db=<database>`, where the database is the one the script reports it connected to. Both need only `MONGODB_URI`; Clerk keys (`CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`) are needed to apply, and `CLERK_ENABLED` isn't. Each apply writes an `auditlogs` entry.

**`npm run admin:grant -- --email <email> --role admin|super_admin`**
- Sets the role in MongoDB, then mirrors it to Better Auth and Clerk.
- Refuses vendors: suspend or reject the vendor first.
- Running it again is a no-op.

**`npm run auth:migrate-better-auth`**
- **Who it covers:** every account without a `clerkId`. Each one is linked to the Clerk user with the same email, or a Clerk user is created for it.
- **Passwords move as-is.** ParkSmart's Better Auth and the older accounts both hash with **bcrypt**. The digest is sent as `password_digest` with `password_hasher: bcrypt`, which Clerk checks natively, so people keep their passwords.
  - Accounts with no digest, or one that isn't bcrypt (counted as `unsupportedHash`), are created without a password and sign in with an email code or a password reset.
- **Emails:** verified emails are created verified. Unverified ones are created `reserved`: they can sign in, and nobody else can claim them.
- **Deactivated accounts** are created banned.
- **Re-running** skips linked accounts. Emails are printed masked (`a***@example.com`).
- The dry run reads MongoDB and, with Clerk keys, checks which emails Clerk already has. It writes nothing.

## The website

The build picks the sign-in provider: with `VITE_CLERK_PUBLISHABLE_KEY` set it uses Clerk, without it Better Auth. Both run behind one `AuthContext`, so pages don't know which is in use.

| | Better Auth | Clerk |
|---|---|---|
| Session | cookie | Bearer token from Clerk's `getToken()`, added to every API request |
| Profile | `GET /api/account/profile` (every deployed API version has it) | `GET /api/v1/me` |
| Sign-in and sign-up forms | ParkSmart's own | Clerk's `<SignIn>` and `<SignUp>` inside the same page frame, with `routing="path"` on `/login/*` and `/register/*` |
| Socket.IO | cookie on the handshake | `auth: { token }`, asked for again on every reconnect |

- **Loading.** `@clerk/react` sits in its own lazy chunk (`clerk-*.js`, budgeted separately), so a Better Auth build never downloads it. Clerk's main script comes from Clerk at run time.
- **Signed out.** A protected page, or an API 401, sends the browser to `/login?redirect=<path>`. After sign-in it goes back there. Only same-site paths are accepted (`safeRedirect` in `utils/authRouting.js`); anything else falls back to the role's home page.
- **Suspended.** When the API answers 403 `ACCOUNT_SUSPENDED`, every signed-in page shows the suspended screen, whose only action is signing out. Other profile errors count as signed out.
- **Theme.** Clerk's components use ParkSmart's CSS variables (`lib/clerk/appearance.js`), so light and dark follow the site.

## Testing without Clerk

`AUTH_PROVIDER=fake` swaps Clerk for an in-memory provider (`createFakeAuthProvider`). It issues random tokens for users a test adds, and records `publicMetadata` writes. Webhooks still go through Clerk's real verifier, with a test signing secret, so the signature tests are real. The fake provider throws if `NODE_ENV=production`, and the config refuses `AUTH_PROVIDER=fake` in production. CI never needs Clerk keys.

## Setting up Clerk

Without these steps everything keeps using Better Auth.

**Local development (optional).**
1. Create a Clerk application. It starts as a development instance.
2. From **API keys**, put `CLERK_SECRET_KEY` (`sk_test_…`) and `CLERK_PUBLISHABLE_KEY` (`pk_test_…`) in `backend/.env`, and set `CLERK_ENABLED=true`. Set `CLERK_AUTHORIZED_PARTIES=http://localhost:3000`.
3. Put the same publishable key in `frontend/.env` as `VITE_CLERK_PUBLISHABLE_KEY`. Restart Vite; `/login` now shows Clerk's form.
4. Under **Paths** in the Clerk dashboard, set the sign-in URL to `/login` and the sign-up URL to `/register`.
5. To try the webhook locally, expose the API with a tunnel and add it as an endpoint (see below).

**Production (before Phase 5 ships).**
1. **Production instance.** Clerk's production instances need a domain you own: the frontend moves from `*.vercel.app` to `parksmart.live` or `app.parksmart.live`. Add the DNS records Clerk's **Domains** page lists in Cloudflare, set to "DNS only". Subdomains of one root share sessions, so `api.parksmart.live` works with either.
2. **Webhook.** Under **Webhooks → Add endpoint**, use `https://api.parksmart.live/api/v1/webhooks/clerk`, subscribed to `user.created`, `user.updated` and `user.deleted`. Copy its signing secret (`whsec_…`).
3. **Render.** Set these variables:
   - `CLERK_ENABLED=true`
   - `CLERK_SECRET_KEY` (`sk_live_…`)
   - `CLERK_PUBLISHABLE_KEY` (`pk_live_…`)
   - `CLERK_WEBHOOK_SIGNING_SECRET`
   - `CLERK_AUTHORIZED_PARTIES` = the frontend origin
   - optionally `CLERK_JWT_KEY`
4. **Vercel.** Set `VITE_CLERK_PUBLISHABLE_KEY`.
5. **Existing users.** Run `npm run auth:migrate-better-auth` against the production database with the production Clerk keys: dry run first, review it, then `--apply --confirm-db=<database>`. Run it after the webhook is set up and before the frontend switches.
