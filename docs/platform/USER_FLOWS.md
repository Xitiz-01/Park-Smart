# User flows and guard matrix

How each kind of user moves through ParkSmart, the states they can be in, and which screen every route shows them. Phase A (the brief's Phases 5 and 6) builds the website against this document. **It is a proposal until approved:** each section separates what ships today from what Phase A changes, and the decisions that need an answer are listed at the end.

Everything here is decided by the backend. The website reads one profile, `GET /api/v1/me`, and routes from it. Clerk's `publicMetadata` mirrors the role for display only; it never grants access (see [AUTH.md](AUTH.md)).

## The states the website routes on

All of these come from `GET /api/v1/me`.

| Field | Values | Meaning |
|---|---|---|
| `user.role` | `customer`, `vendor`, `admin`, `super_admin` | What the account may do. Changed only by the backend. |
| `user.status` | `active`, `suspended` | Suspended accounts are refused by every API call. |
| `user.onboarding.state` | `complete`, `vendor_applicant` | `vendor_applicant`: signed up as an operator and not yet approved. |
| `vendor.vendorStatus` | `pending`, `active`, `rejected`, `suspended` | The operator application. `active` opens the operator area. |
| `vendor.verification.overallStatus` | `NOT_STARTED`, `PENDING`, `UNDER_REVIEW`, `VERIFIED`, `REJECTED`, `RESUBMISSION_REQUIRED` | Identity and business checks (KYC). `VERIFIED` is one half of the publish gate. |
| `vendor.verification.bankStatus` | same vocabulary | Bank account check. |
| `vendor.verification.payoutEligible` | `true`, `false` | `overallStatus === VERIFIED && bankStatus === VERIFIED`. |

From these, the website derives one **journey state** per user:

| Journey state | Rule |
|---|---|
| `signed-out` | no session |
| `suspended` | `user.status === 'suspended'` (checked first, for every role) |
| `driver` | `role === 'customer'` and onboarding `complete` |
| `applicant` | `role === 'customer'`, onboarding `vendor_applicant`, no application yet |
| `applicant-pending` | application `pending` |
| `applicant-rejected` | application `rejected` |
| `operator-suspended` | application `suspended` (the backend has already moved the role back to `customer`) |
| `operator` | `role === 'vendor'` and application `active` |
| `admin` | `role === 'admin'` |
| `super-admin` | `role === 'super_admin'` |

## Signing up and signing in

### Today

`/register` and `/login` use Better Auth (email and password). Every new account is a driver. A driver who wants to list parking opens **List your parking** on the landing page, which leads to `/vendor/apply`.

### Phase A

Sign-up asks one question first, then hands over to Clerk. The answer travels as Clerk `unsafeMetadata.intendedRole`. The backend honours only `customer` or `vendor`, and `vendor` only means "applicant": nobody becomes an operator or an admin by signing up.

```mermaid
flowchart TD
  L[Landing page] -->|Find parking| R1
  L -->|List your parking| R2
  R[/register/] --> C{What brings you here?}
  C -->|I want to find parking| R1[intendedRole = customer]
  C -->|I operate parking| R2[intendedRole = vendor]
  R1 --> S[Clerk sign-up form]
  R2 --> S
  S --> V{Email verified?}
  V -->|not yet| VP[Check your email screen<br/>choice is kept across the round trip]
  VP --> V
  V -->|yes| P[First API call provisions the account<br/>role customer, onboarding from intendedRole]
  P --> ME[GET /me]
  ME --> HOME[Post-sign-in routing]
  LOGIN[/login/] --> CS[Clerk sign-in] --> ME
```

- The two choices are keyboard-accessible cards with one line each: "Find and book parking near you" and "List your car park and take bookings".
- The landing page's two buttons skip the question by opening `/register?as=driver` or `/register?as=operator`.
- Anyone already signed in who opens `/register` or `/login` is sent to their home screen; the question is never shown to them.
- `/login` is plain sign-in. An existing Better Auth account keeps its role: the migration links it to Clerk by verified email (`npm run auth:migrate-better-auth`, run by the owner against Atlas).
- Until Clerk is configured for production (`VITE_CLERK_PUBLISHABLE_KEY` set on Vercel), the website keeps today's Better Auth forms. Both paths read `/me` and route the same way.

## Post-sign-in routing

One function, `getDefaultRoute(me)`, decides where a user lands. A deep link the user was trying to open is kept and wins whenever their role may open it.

| Journey state | Lands on | Today |
|---|---|---|
| `suspended` | Suspended screen | refused at the API, screen varies |
| `driver` | `/dashboard`, or `/dashboard/vehicles` with an "add your first vehicle" prompt if they have none | `/dashboard` |
| `applicant` | `/vendor/apply` | `/dashboard` (no applicants yet) |
| `applicant-pending`, `applicant-rejected`, `operator-suspended` | `/vendor/status` | `/vendor/status` |
| `operator` | `/vendor`, which opens on the onboarding checklist until the first location is published | `/vendor` |
| `admin`, `super-admin` | `/admin` | `/admin` |

## Driver

```mermaid
flowchart LR
  D[Dashboard] --> N[Find parking<br/>/dashboard/nearby]
  N --> B[Book a bay or a charger<br/>/dashboard/parking/:id]
  B --> MB[My bookings]
  D --> VH[Vehicles]
  D --> PR[Profile]
  B -.no vehicle yet.-> VH
```

Booking states (unchanged by Phase A; EV bookings reserve the exact charger):

```mermaid
stateDiagram-v2
  [*] --> upcoming: booked
  upcoming --> active: check-in
  upcoming --> cancelled: cancel
  active --> completed: check-out (billed from check-in)
  active --> cancelled: cancel
  completed --> [*]
  cancelled --> [*]
```

Nothing moves a booking on its own at the start or end time; check-in and check-out do.

`paymentStatus` (`pending`, `paid`, `refunded`) is shown as "Payment pending" until online payment arrives in Phase E (Razorpay).

Phase A changes for drivers:

- No operator or admin links anywhere, including **List your parking**: drivers who later want to list parking are a separate decision (see the end).
- With no vehicle saved, booking explains why and links to **Add a vehicle**, then returns to the booking.
- If the session expires mid-booking, the chosen location, vehicle and time are kept; after signing in again the driver returns to the same booking page with them filled in.

## Operator

### Application, then verification, then publishing

Two gates, each with its own reviewer action:

1. **The application** (`vendor.vendorStatus`). An admin approves it; approval makes the account a `vendor` and opens the operator area.
2. **Verification** (`vendor.verification`). Identity and business checks gate publishing; the bank check gates payouts. Each location also needs its own verified parking authorisation before it can go live.

```mermaid
stateDiagram-v2
  [*] --> applicant: signs up as operator
  applicant --> pending: submits application (/vendor/apply)
  pending --> active: admin approves (role becomes vendor)
  pending --> rejected: admin rejects
  active --> suspended: admin suspends (role back to customer)
  rejected --> [*]
  state active {
    [*] --> NOT_STARTED
    NOT_STARTED --> PENDING: uploads documents
    PENDING --> UNDER_REVIEW
    UNDER_REVIEW --> VERIFIED
    UNDER_REVIEW --> RESUBMISSION_REQUIRED
    UNDER_REVIEW --> REJECTED
    RESUBMISSION_REQUIRED --> PENDING: uploads again
  }
```

### Locations

```mermaid
stateDiagram-v2
  [*] --> draft: create location
  draft --> active: publish (needs overallStatus VERIFIED and a VERIFIED authorisation for this location)
  active --> inactive: operator pauses
  inactive --> active: publish again (same gate)
```

The publish gate is the backend's `canPublishLocation`; the website only explains it.

### The onboarding checklist (Phase A)

`/vendor` opens on a checklist until the first location is live. Each step shows its state and, when locked, why:

| Step | Done when | Locked until |
|---|---|---|
| Business profile | application approved | (always first) |
| Verification | `overallStatus === VERIFIED` | profile done |
| First location | a draft exists | profile done (drafting doesn't wait for verification) |
| Parking authorisation | the location's authorisation is `VERIFIED` | first location |
| Publish | a location is `active` | verification and authorisation |
| Bank and payouts | `payoutEligible` | verification |

The checklist always highlights the next step that's possible. Operators can still draft while verification is under review; publishing explains what's missing.

## Admin and super-admin

```mermaid
flowchart LR
  A[Admin dashboard] --> AV[Vendor applications<br/>approve, reject, suspend]
  A --> VV[Verification reviews]
  A --> AU[Users<br/>suspend, reactivate]
  A --> AB[Bookings]
  A --> AS[Slots]
  AU -.super-admin only.-> RR[Change a user's role<br/>to admin or back]
```

- Admins can't book parking (they have no booking permission); `/dashboard` sends them to `/admin`.
- Only super-admins see role changes. A role change refuses vendors and accounts that have never signed in, and is mirrored to Clerk.
- The first super-admin is granted with `npm run admin:grant`; admins are never created by sign-up.

## Guard matrix

What each route shows each journey state. **Allow** renders the page; **→ x** redirects to x; **403** renders the "this area is for operators" page in place (the URL stays, nothing is revealed about the page). Rows marked *change* differ from today.

| Route | signed-out | driver | applicant | applicant-pending / rejected / operator-suspended | operator | admin / super-admin |
|---|---|---|---|---|---|---|
| `/` | allow | allow | allow | allow | allow | allow |
| `/login`, `/register` | allow | → home | → home | → home | → home | → home |
| `/dashboard/*` (find, book, bookings, vehicles, profile) | → `/login` (deep link kept) | allow | → `/vendor/apply` *change* | → `/vendor/status` *change* | allow (operators can park too) | → `/admin` *change* |
| `/vendor/apply` | → `/login` | 403 *change* | allow | → `/vendor/status` | → `/vendor` | → `/admin` |
| `/vendor/status` | → `/login` | 403 *change* | → `/vendor/apply` | allow | → `/vendor` | → `/admin` |
| `/vendor/*` (checklist, locations, slots, bookings, verification, profile) | → `/login` | 403 *change* | → `/vendor/apply` | → `/vendor/status` | allow | → `/admin` |
| `/admin/*` | → `/login` | → `/dashboard` | → `/vendor/apply` | → `/vendor/status` | → `/vendor` | allow |
| `/admin/users` role change | n/a | n/a | n/a | n/a | n/a | super-admin only (hidden for admins) |
| any other URL | 404 page *change* | 404 page | 404 page | 404 page | 404 page | 404 page |

`suspended` overrides every row except `/`: a suspended account sees the Suspended screen. A signed-in user whose profile can't load (API down) sees the Offline screen, never a blank page.

## Screens for edge states (Phase A)

| Screen | Shown when | Offers |
|---|---|---|
| Check your email | Clerk sign-up waiting for email verification | resend code, change email |
| Suspended | `user.status === 'suspended'` | sign out, contact support |
| Session expired | a request returns 401 while signed in | sign in again, then return to the same page with unsaved booking choices restored |
| This area is for operators (403) | a driver opens an operator URL | back to your dashboard |
| Not found (404) | unknown URL | home |
| Offline / service unavailable | `/me` fails with a network error or 503 | retry |
| Loading | Clerk or `/me` still loading | bay loader, never a blank page |

Empty states give one next action per role: a driver with no bookings gets **Find parking**, an operator with no locations gets **Add your first location**, an admin with no pending applications gets nothing to do and says so.

## Decisions to approve

1. **Drivers who want to list parking later.** The brief says drivers never see "become an operator". Today the landing page offers **List your parking** to signed-in drivers (`/vendor/apply`). Proposal: remove it for signed-in drivers; an admin can change the role on request. Alternative: a hidden `/partners` page, as the brief suggests, decided separately.
2. **Two gates for operators.** Proposal: keep both, as today (admin approves the application, then verification gates publishing and payouts). The alternative merges them so verification alone opens the operator area; that changes the backend and is a bigger piece of work.
3. **Rejected applications.** Today a rejected applicant can't apply again (the backend answers 409). Proposal: keep that for Phase A and show "contact support" on `/vendor/status`; resubmission is a later backend change.
4. **Customer URL inside the operator area returns 403, admin URL returns a redirect.** This follows the brief. The 403 page says "this area is for operators" and links home; it doesn't say what the page was.
5. **Operators can book parking.** Their permissions include booking, so `/dashboard/*` stays open to them. Proposal: keep, and show a "Find parking" link in the operator menu.
