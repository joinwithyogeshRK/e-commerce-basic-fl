# Atlas & Oak — Project State & Technical Handoff

**Repository:** `~/e-commerce-basic-fl` (package name `maison-fl`)
**Document date:** 14 December 2026
**Audience:** a reviewing engineer (human or AI) who has never seen this codebase and needs to
examine it, find what is wrong, and give direction.

This document is written to be *checkable*. Where it makes a claim about behaviour, it names the
file. Where a claim has not been verified, it says so. Nothing here should be taken on trust —
every section is intended as something to go and confirm.

---

## 1. What this is

A single-brand premium fashion, accessories and footwear e-commerce application for the Indian
market. **Single brand — not a marketplace.** There are no sellers, no commission, no vendor
onboarding. A seller domain existed in the original scaffold and was deliberately removed
(migrations `0004_drop_seller_domain.sql`, `0006_retire_seller_roles.sql`,
`0011_drop_order_commission.sql`).

It began life as a front-end demo with all state in `localStorage`. It has been progressively
replaced with a real server-backed application across six phases. **That replacement is not
finished**, and the half-replaced state is the single most important thing for a reviewer to
understand — see §12 and §14.

---

## 2. Current status in one paragraph

Catalog, inventory, cart, wishlist, addresses, order placement and admin order management are
built server-side, are backed by PostgreSQL, and are covered by 616 passing tests. Phone-OTP
authentication and RBAC are real. **However:** the customer-facing `/checkout` page is still the
original localStorage demo and does not call the real checkout API; payment and transactional
email are not integrated; checkout is deliberately *disabled* until shipping and tax policy are
configured; product prices are fabricated USD placeholders; no delivery/courier integration
exists; nothing since Phase 1 has been committed to git.

---

## 3. Stack

| Concern | Choice |
|---|---|
| Framework | Next.js 15.5.29, App Router, React 19 |
| Language | TypeScript (strict) |
| Styling | Tailwind CSS 3 |
| ORM | Drizzle ORM 0.45, drizzle-kit 0.31 |
| Database | PostgreSQL 17.12 — Docker locally (`docker-compose.dev.yml`, port **55432**), Neon in prod |
| DB driver | `node-postgres` locally (`DB_DRIVER=node`), `@neondatabase/serverless` over WebSocket in prod (`DB_DRIVER=neon`) |
| Validation | Zod 4 |
| Tests | Vitest 5, `fileParallelism: false`, **real Postgres** (no mocks for DB) |
| SMS | Fast2SMS (configured, not load-tested) |
| Hosting target | Vercel |

No Redis, no Elasticsearch, no external search service. Search is Postgres FTS (`english` config,
GIN index) with a `pg_trgm` trigram fallback — see migration `0005`.

---

## 4. Repository layout

```
app/                  Next.js App Router — pages and /api routes
  api/v1/             The real, server-backed API (everything below `v1` is current)
  api/assistant|email|payment/   LEGACY DEMO ROUTES — see §13, these are a problem
core/                 Infrastructure, no business logic
  config/env.ts       Zod-validated environment contract; nothing reads process.env directly
  db/                 Drizzle client, transaction helper, schema barrel
  errors/             AppError + error-code taxonomy
  http/               route() wrapper, response envelope, idempotency
  jobs/               DB-backed job queue (types, runner)
  observability/      AsyncLocalStorage request context + structured logging
  security/           session, rbac, rbac-sync, rate-limit, otp, phone, guards
  sms/                Provider registry, Fast2SMS adapter, delivery reports
modules/              Business domains (a modular monolith)
  catalog/            Products, variants, categories, collections, search
  identity/           Users, phone identities, addresses
  inventory/          Stock, warehouses, movements, reservations, reconciliation
  cart/               Cart + wishlist, guest tokens, merge
  orders/             Checkout config/service, order service, order repository
  platform/           Audit log
components/           React components (storefront, admin, account)
lib/                  LEGACY demo layer — store.tsx, seed.ts, types.ts, email templates, assistant
drizzle/              12 SQL migrations + drizzle snapshots
scripts/              migrate, seed, seed-catalog, run-jobs, rbac-sync
tests/unit/           8 files — pure logic
tests/integration/    25 files — real database
docs/ARCHITECTURE.md  ~1,620 lines, 32 sections — the detailed design record
```

---

## 5. The one HTTP boundary — `core/http/handler.ts`

Every `/api/v1` route is wrapped by a single `route()` function. It runs, in order:

1. Request context + correlation id (`x-request-id` echoed if well-formed, else generated)
2. **Authentication** — resolves the session cookie into a `SessionPrincipal`
3. **Authorisation** — `permission` option, checked against DB-derived permissions
4. **Rate limiting** — policy per route, DB-backed counters
5. **Validation** — Zod schemas for body / query / params
6. **Idempotency** — if the route declares a scope, requires an `Idempotency-Key`
7. Handler
8. Response envelope + error → HTTP status mapping

The reason this matters: **a new endpoint cannot forget a security control**, because the control
lives in the wrapper rather than in a checklist. A reviewer should verify this claim by checking
that no `app/api/v1/**/route.ts` exports a bare handler. (Last checked: none did.)

Handlers receive `ctx.setHeader` rather than calling `cookies()` from `next/headers` — that
function throws outside a request scope, which made handlers untestable. This was a real bug,
fixed twice.

---

## 6. Authentication — phone + SMS OTP

**There is no password anywhere in the system.** Email/password auth was removed in favour of
phone OTP (migration `0001`). `users.email` exists but is a contact field, never an
authentication factor.

Flow:

```
POST /api/v1/auth/otp/request   { phone }
    -> normalise to E.164 via libphonenumber-js (default region IN)
    -> rate limit on TWO axes: 5/hr per phone, 20/hr per IP
    -> generate OTP, store only a HASH (core/security/otp.ts)
    -> send via the SMS provider registry (Fast2SMS in prod, `mock` in dev)
    -> resend cooldown 60s; TTL 300s; max 5 attempts

POST /api/v1/auth/otp/verify    { phone, code }
    -> rate limit 10/15min per phone, 50/15min per IP
    -> constant-time compare against the stored hash
    -> on success: create session, merge any guest cart into the account
    -> Set-Cookie: ao_session

GET  /api/v1/auth/session       current principal
POST /api/v1/auth/logout        revokes server-side
```

**Sessions** (`core/security/session.ts`) are opaque and server-side, not JWTs. The browser gets a
256-bit random token; the database stores only its SHA-256 digest. Stateful was chosen
deliberately so access can be revoked instantly. Cookie: `ao_session`, `httpOnly`, `sameSite=lax`,
`Secure` in production, TTL 30 days (`SESSION_TTL_DAYS`).

**Delivery honesty:** Fast2SMS offers no webhook signature, so the delivery-report webhook is
authenticated by a high-entropy secret path segment (`SMS_WEBHOOK_TOKEN`). This is a capability
URL — weaker than a signature, and the code says so. **No end-to-end real SMS delivery test has
been performed.** Do not claim OTP delivery works in production until one has.

---

## 7. Authorisation — RBAC

Roles: `customer`, `catalog_manager`, `support`, `admin`, `super_admin`.
Permissions are `domain:resource.action` strings; the canonical list is `core/security/rbac.ts`.

The critical design point: **`resolveSession` reads permissions from the `role_permissions` table,
not from the `ROLE_PERMISSIONS` map in code.** The map is intent; the table is authority. Drift
between them was previously invisible in both directions (a permission added in code but never
seeded silently disabled a capability; a grant left behind after code dropped it silently kept
working). `core/security/rbac-sync.ts` now diffs them.

- `npm run rbac:check` — exits non-zero on drift (CI gate)
- `npm run rbac:sync -- --apply` — reconciles, **never automatic**, because granting admin
  permissions as a side effect of process startup is exactly the silent privilege change this
  module exists to prevent.

Admin UI boundary is `app/admin/layout.tsx` — a Server Component that resolves the principal
before any admin markup is produced. It replaced a client-side gate that compared a credential
pair imported from `lib/seed.ts`; that pair was bundled into the browser and bypassable by setting
one localStorage key. **If you find any remaining client-side authorisation, it is a bug.**

Account boundary is `app/account/layout.tsx` → `requireUser()`.

---

## 8. Data model and migrations

12 migrations, `drizzle/0000` … `drizzle/0011`. Verified to apply cleanly to an empty database.

Conventions:
- **UUIDv7 primary keys** (time-ordered, index-friendly)
- **Money is `numeric(12,2)` in the DB and a branded integer `Minor` type in code.** Floating
  point is never used for money anywhere. `core/money.ts` owns the conversions.
- Optimistic concurrency via `version` columns on mutable aggregates
- Soft deletion where history matters (addresses, products)
- Audit rows for every privileged state change (`modules/platform/audit-service.ts`)

Notable migration history worth knowing:
- `0004`, `0006`, `0011` — removal of the marketplace/seller domain
- `0007` — `warehouse.is_active` integer → boolean (drizzle generated invalid SQL for this; it was
  hand-corrected)
- `0008`/`0009` — guest cart support; `0008` was authored `--custom`, which left drizzle's snapshot
  describing the pre-Phase-5 schema. Repaired by generating a clean baseline and chaining it as
  `0009`.
- `0010`/`0011` — checkout columns (additive) then the commission drop (destructive), split
  because drizzle-kit cannot distinguish an add from a rename when a diff contains both.

### Hazard: migrations can record as "applied" while doing nothing

During Phase 6 a script of mine prepended headers with
`open(p,'w').write(header + open(p).read())`. `'w'` truncates *before* the inner read runs, so it
**erased the SQL from `0010` and `0011`**. Drizzle applied two comment-only files and recorded
them as successful. The ledger said 12 applied; the schema had none of the changes. It was caught
only because a test failed on a missing column.

**Lesson for the reviewer: `__drizzle_migrations` row count proves nothing. Verify columns.**
The repair was: restore the SQL, delete the two bogus records from both databases, re-apply.

---

## 9. Modules — status by domain

| Module | State | Notes |
|---|---|---|
| **catalog** | Built, tested | Products, generic variant options, categories, collections, FTS + trigram search, facets, keyset pagination, JSON-LD. No hardcoded `size`/`color` — option dimensions are discovered from data (`modules/catalog/variant-options.ts`). Option-less products get an implicit default variant. |
| **identity** | Built, tested | Phone OTP, sessions, RBAC, addresses with Indian PIN/phone/state validation |
| **inventory** | Built, tested | Receipts, adjustments, damage/shrinkage, immutable movement ledger, atomic reservations, low-stock thresholds, safety stock, reorder points, report-only reconciliation job |
| **cart** | Built, tested | Server-backed, guest tokens, guest→account merge on sign-in, wishlist, move-to-cart |
| **orders** | Built, tested, **gated** | Checkout quote + place, order history, admin order management, unpaid-order expiry. Refuses to operate until shipping/tax are configured (§11) |
| **platform** | Built | Audit log, job queue, idempotency store, rate-limit counters |
| **payments** | **Does not exist** | Deliberately. Boundary prepared only |
| **email/notifications** | **Does not exist** | Deliberately. Hook points documented only |
| **shipping/delivery** | **Does not exist** | No courier, no AWB, no tracking, no label |
| **returns / reviews / promotions** | **Do not exist** | Admin pages are placeholders |

---

## 10. Inventory reservation mechanics (the part most likely to be subtly wrong)

Availability has exactly one definition, in `modules/inventory/availability.ts`:

```
available = GREATEST(on_hand - reserved - safety_stock, 0)
```

Reservation is a single atomic conditional UPDATE:

```sql
UPDATE ... SET reserved = reserved + $qty
WHERE on_hand - reserved - safety_stock >= $qty
```

If zero rows update, there was no stock. There is no read-then-write race. Multi-line reservations
acquire locks in a canonical order to prevent deadlock. Sweeps use `FOR UPDATE SKIP LOCKED`.

- Default reservation TTL: **15 minutes** (`DEFAULT_RESERVATION_TTL_MS`)
- Stock is **held** on order placement, **committed** (deducted) only on verified payment
- `releaseReservations` only acts on reservations still `held`, so repeated sweeps cannot return
  units twice

`modules/inventory/reservation-service.ts` was explicitly off-limits during Phase 6 and was **not
modified**. A reviewer can confirm this with `git diff`.

---

## 11. Checkout — and why it is switched off

`modules/orders/checkout-config.ts` is the most important file to review for business honesty.

The previous `order-service.ts` contained `DEFAULT_TAX_BPS = 800` — an invented 8% tax applied to
every order — and defaulted shipping to zero. Both were placeholders that would have charged
customers amounts the business never agreed to. They were removed, and **nothing was substituted
in their place.**

```
CHECKOUT_SHIPPING_MODE   unconfigured | free | flat
CHECKOUT_SHIPPING_FLAT_MINOR   (required when mode=flat)
CHECKOUT_TAX_MODE        unconfigured | none | inclusive | exclusive
CHECKOUT_TAX_BPS         (required when mode=inclusive|exclusive)
```

Default is `unconfigured`. `requireConfiguredCheckout()` throws `DEPENDENCY_UNAVAILABLE` naming
exactly which variables are missing. **No order can be placed until a human decides these.** This
is intentional and should not be "fixed" by inventing defaults.

### Checkout flow as built

```
GET  /api/v1/checkout/quote   (read-only, reserves nothing)
POST /api/v1/checkout/place   (one transaction)

place:
  withTransaction:
    withTransactionalIdempotency(scope=checkout, key=hash(owner || clientKey)):
      1. load + lock the active cart (status='active' only)
      2. revalidate every line: product visible, variant active, stock TRACKED,
         available >= qty, live catalogue price
      3. if prices moved -> refuse unless `acknowledgedPrices` matches
         (acknowledgement can never LOWER a charge; it only records what the
         customer was shown)
      4. compute totals from the configured policy (refuses if unconfigured)
      5. reserveStock(...) inside the SAME transaction
      6. insert order (status=pending, paymentStatus=unpaid) + order_items,
         snapshotting title, SKU, options, image, unit price, and the ADDRESS as JSON
      7. mark cart status='converted' (not emptied — the lines are the record)
```

Key properties, each covered by a test:
- Address is **snapshotted**, not foreign-keyed — editing or deleting the saved address afterwards
  does not change what the order says was shipped where
- Ownership comes from the session only; **no request accepts a `userId` or `cartId`**
- Another customer's address id returns **404, not 403** (no enumeration oracle)
- Untracked stock is refused — "unknown" is not "yes"
- Failure leaves the cart `active` and intact, with zero reservations
- Duplicate submission yields one order and one reservation
- All blocking line issues are reported together, before the "bag is empty" check (an early
  version wrongly said "empty" when every line had been withdrawn)

### Order lifecycle

```
pending ──cancel──> cancelled
   └──(verified payment only)──> confirmed ──> processing ──> shipped ──> delivered
```

`confirmed` appears in **no** administrative transition table, and the admin status endpoint's
enum contains no payment value. Staff cannot mark an unpaid order as paid. The only path to
paid/confirmed is `confirmOrderPayment(orderId)`, which is idempotent, commits the reservation,
and is **unreachable from any HTTP route today**.

---

## 12. Background jobs

DB-backed queue, `core/jobs/`. A partial unique index on `unique_key` (queued/running only) makes
duplicate enqueues no-ops.

| Job | Purpose |
|---|---|
| `inventory.expire_reservations` | Release lapsed holds |
| `inventory.reconcile_balances` | **Report-only** balance-vs-ledger drift; never repairs, because a silent repair erases the evidence |
| `orders.expire_unpaid` | Release the hold and cancel unpaid orders past their reservation deadline |
| `cart.purge_guest_carts` | Expired guest carts/wishlists |
| `platform.purge_idempotency`, `platform.purge_rate_limits` | Housekeeping |
| `identity.purge_expired_sessions`, `identity.purge_otp_challenges`, `identity.expire_unreported_sms` | Housekeeping |

Production trigger is `POST /api/v1/jobs/run`, authenticated by `JOB_RUNNER_TOKEN`.

**No production cron is configured.** `orders.expire_unpaid` must run at least as often as the
15-minute reservation TTL or stock stays held on dead orders.

---

## 13. SECURITY FINDINGS

Ordered by what I would fix first. Severities are my assessment; challenge them.

### 13.1 HIGH — three unauthenticated legacy demo API routes are live

| Route | What it does |
|---|---|
| `app/api/payment/route.ts` | **Simulated card/UPI/COD payment.** Returns `{ ok: true, status: 'paid', reference }` for test card `4242…`. No auth, no rate limit, no DB. |
| `app/api/email/route.ts` | Builds an email and, **if `RESEND_API_KEY` is set, actually sends it via Resend** — with the recipient taken from the request body. No auth, no rate limit. |
| `app/api/assistant/route.ts` | Canned chat responder. No auth, no rate limit. |

None of these use the `route()` wrapper, so none have authentication, rate limiting or input
validation.

- The **email route is an open relay the moment a Resend key is configured.** Anyone could POST
  arbitrary recipients and have mail leave your domain. That is a deliverability and reputation
  risk, not just a spam one.
- The **payment route cannot mark a real database order paid** (it touches no DB), so it is not a
  direct payment-fraud path *today*. It is still a live endpoint that tells a browser "paid", and
  it is exactly the kind of thing that gets wired up by accident later.

**Recommendation: delete all three, or at minimum put them behind the `route()` wrapper with auth
and rate limiting, before any deploy.**

### 13.2 HIGH — `/checkout` is still the demo and creates no real order

`app/checkout/page.tsx` (464 lines) imports `useCart`, `useOrders`, `useMail` from `lib/store`,
`shippingMethods` from `lib/seed`, defaults the address country to **"United Kingdom"**, posts to
`/api/payment`, then posts to `/api/email`. It never calls `/api/v1/checkout/place`.

So the real Phase 6 checkout — the transactional, reservation-integrated, idempotent one — **has
no user interface**. A customer completing the visible checkout gets a fake order in localStorage
and a success screen. Inventory is never reserved. No row is written.

This is the largest single gap in the project and arguably a trust issue rather than only a
technical one.

### 13.3 MEDIUM — no CSRF token; relying on `SameSite=Lax` alone

Both the session cookie and the guest cart cookie are `httpOnly; SameSite=Lax`. There is no CSRF
token, no `Origin`/`Referer` check, and no `middleware.ts`. `AUTH_SECRET`'s doc comment mentions
"CSRF token HMACs" but **no CSRF implementation exists** — the comment is stale.

`SameSite=Lax` does block cross-site POSTs in current browsers, so this is defence-in-depth rather
than an open hole. But it is a single control with no second layer, and `Lax` has historically had
gaps. An `Origin` check in `route()` would be cheap.

### 13.4 MEDIUM — `x-forwarded-for` is trusted for rate-limit identity

`clientIdentifier()` in `core/http/handler.ts` takes the first value of `x-forwarded-for` for
anonymous callers. Behind Vercel that header is trustworthy; direct exposure of the origin would
let an attacker rotate the header and bypass IP rate limits — including OTP request limits, which
cost real money per SMS. Worth pinning to the platform's trusted header and documenting the
deployment assumption.

### 13.5 LOW/INFO — things verified as *correct*, listed so you can re-check rather than assume

- No secrets in the repo; `.env.example` has placeholders only
- `FAST2SMS_API_KEY` is server-only, never logged, never in a response
- OTPs are stored hashed, compared in constant time
- Session tokens are stored hashed
- No client-supplied role, permission, price, or customer id is ever trusted
- All DB access is server-side; the browser never gets a connection
- IDOR paths return 404 rather than 403
- Idempotency keys are namespaced by owner — an earlier version let one customer replay another's
  operation, which was found and closed in Phase 5.1
- Rate-limit counters are atomic (`ON CONFLICT … count + 1`)
- Images are stored as paths, not binaries in Postgres

---

## 14. GAPS — what is missing, by category

### 14.1 Code gaps (engineering can close these alone)

1. **Checkout UI is not wired to the checkout API** (§13.2) — the top priority
2. **Three legacy demo routes still live** (§13.1)
3. **`lib/store.tsx` is half-migrated.** `useCart` and the wishlist in `useMisc` are both
   genuinely server-backed (they fetch `/api/v1/cart` and `/api/v1/wishlist`). But `useCatalog`,
   `useOrders` and `useMail` are still `localStorage`, and `useOrders`/`useMail` are what the demo
   checkout writes to.
4. **A vestigial client-side `admin` boolean persists in `localStorage`** —
   `usePersisted<boolean>('admin', false)` at `lib/store.tsx:525`, still exported from
   `MiscContext`. It is the remnant of the old bypassable admin gate. **No live component reads
   it** (every `useMisc()` call site consumes only `toast`), so it is dead rather than exploitable
   — but it is exactly the kind of leftover a future developer reintroduces a bypass with. Delete
   it.
5. **`lib/seed.ts` (591 lines) is still imported by live components** and ships fabricated products
   and shipping methods into the browser bundle. It also carries stale demo copy — e.g.
   `statusNote()` in `lib/store.tsx` says "Packed at our Antwerp warehouse" and "payment
   authorised", neither of which is true of this business.
6. **No CSRF layer** (§13.3)
7. **Placeholder admin pages** — `promotions`, `returns`, `reviews`, `reports`, `users`,
   `settings`, `brands`, `audit-logs`, `emails`, `dashboard` exist as routes but are not backed by
   real services. They should be hidden or labelled rather than presented as working.
8. **`availability` is omitted from product JSON-LD** — honest (we did not want to claim stock we
   had not verified) but incomplete for rich results.

### 14.2 Business decisions (engineering is blocked until a human answers)

1. **Shipping policy** — free, or flat at what amount?
2. **Tax policy** — none / inclusive / exclusive, at what rate? Note the current single-rate model
   cannot express Indian GST apparel slabs (commonly 5% below ₹1,000, 12% above). If slabs apply,
   the model needs changing, not just configuring.
3. **Real INR product prices.** The dev catalogue is fabricated **USD** (`scripts/seed-catalog.ts`,
   `CURRENCY = 'USD'`). Every `currency` column already defaults to `'INR'`. These were
   deliberately *not* converted at an exchange rate, because that would invent prices just as
   surely as making them up. Real price points must come from the business.
4. **Will you accept COD?** It costs roughly ₹60–80 more per shipment in direct fees, and
   materially more once RTO (refused-delivery return freight) is included. Prepaid-only is simpler
   and cheaper but will cost some conversions in India.
5. **Reservation window for unpaid orders** — currently the inventory default of 15 minutes.
6. **Whether to collect an email address at checkout** (`orders.email` is nullable because phone is
   the auth factor).

### 14.3 Integrations not built

- **Payment (Razorpay)** — chosen, not integrated. No SDK, no key, no simulated success. The
  boundary (`confirmOrderPayment`) is prepared and idempotent.
- **Email (Resend)** — not integrated. Hook points documented: order placed, payment
  succeeded/failed, cancelled, shipped, delivered.
- **Delivery/courier** — nothing at all. No AWB field, no tracking URL, no label generation, no
  courier webhook. Options discussed: manual AWB entry (viable at launch), aggregator API
  (Shiprocket/Delhivery One), or direct courier contract at volume. **The order schema has no
  shipment entity yet** — adding one is a small migration, but it does not exist.

### 14.4 Infrastructure / operations

- **No production cron** — expiry, reconciliation and cleanup all depend on it
- **No production deployment** — never deployed
- **No end-to-end SMS delivery test** — Fast2SMS is configured but unproven in the wild
- **No error-tracking provider** wired (errors stay in structured logs)
- **No backup/restore runbook**
- **Nothing committed since Phase 1.** `git log` ends at the SMS hardening commit of 11 Dec 2026.
  Working tree: **186 changed files, ~4,857 insertions / 2,956 deletions, plus 142 untracked
  files.** Phases 3, 3.5, 4, 4.1, 5, 5.1 and 6 exist only in the working tree. **This is the
  single largest operational risk in the project** — an accidental `git checkout .` destroys weeks
  of work. Committing should arguably happen before anything else in this document.

---

## 15. Verification status

Last full run, with actual exit codes:

| Check | Command | Exit | Result |
|---|---|---|---|
| Typecheck | `npx tsc --noEmit` | 0 | clean |
| Lint | `npm run lint` | 0 | clean |
| Tests | `npx vitest run` | 0 | **616 passed / 616**, 33 files |
| Build | `npm run build` | 0 | compiled |
| RBAC drift | `npm run rbac:check` | 0 | no drift |
| Fresh-DB migrate | `APP_ENV=test npm run db:migrate` | 0 | 12 applied, columns verified individually |
| Schema snapshot | `npm run db:generate` | — | "No schema changes" |

Tests run against a **real PostgreSQL** instance, not mocks. Integration coverage includes
concurrency (two simultaneous checkouts for one unit of stock → exactly one order), authorisation
(a catalog manager gets 403 on order writes), IDOR, idempotency replay, and reservation release.

**What the tests do NOT prove:** that production works. There is no deployment, no real payment,
no real SMS delivery, no real courier, and no load testing. Tests passing is not production
readiness, and should not be reported as such.

---

## 16. Footguns discovered in this codebase (so you do not rediscover them)

These were each real, shipped bugs. They are recorded because they are the kind of thing that
recurs.

1. **Drizzle `sql` interpolation of a column alone renders unqualified.** `${products.id}` emits
   `"id"`, which inside a correlated subquery resolves to the *inner* table — producing
   `m.variant_id = m.variant_id`, always true. Use `${products}.id`. This was wrong at 19 sites.
2. **`sqlState()` read `e.code`, but Drizzle wraps errors** in `DrizzleQueryError` with the pg
   error on `.cause`. Serialization failures were therefore **never retried** from Phase 1 until
   found. Walk the cause chain.
3. **`substring(path from $1)` with a text-bound parameter is the regex form**, not the offset
   form — it NULLed whole category subtrees. Use `substr(path, $1::int)`.
4. **`instrumentation.ts` breaks every page** in this setup: Next compiles it for the Edge runtime,
   and tracing `pg` fails to resolve `fs`. It was removed.
5. **Retrying inside an aborted transaction yields `25P02`**, not the original error. One
   transaction per attempt.
6. **drizzle-kit blocks on a TTY rename prompt** when a diff contains both adds and drops. Split
   into additive-then-destructive migrations.
7. **drizzle generates invalid SQL** for integer→boolean casts (no implicit cast; a default blocks
   it) and silently drops indexes when dropping a generated column. Print and read generated SQL
   before applying.
8. **`FOR UPDATE SKIP LOCKED` legitimately skips rows**, so asserting on a single batch's counter
   is flaky. Drain until terminal.

---

## 17. Standing constraints (treat as non-negotiable)

These were set by the project owner and have been honoured throughout. A reviewer should hold any
future work to them:

- Never commit real secrets or API credentials
- Never expose the Fast2SMS key to the browser or any public env var
- Never log API keys, OTPs or sensitive customer data
- Never use floating point for money
- Never trust a client-supplied admin role, customer id, cart id, or price
- All database access stays server-side
- Never simulate a successful payment; never mark an order paid without verified evidence
- Do not invent shipping charges, tax percentages, delivery estimates, discounts, stock counts or
  product prices
- Do not weaken or delete tests to obtain a pass
- Do not claim a check passed unless it actually ran
- Do not claim production readiness merely because tests pass

---

## 18. Suggested order of work (my recommendation — argue with it)

1. **Commit everything.** Six phases of work are untracked. Nothing else matters if it is lost.
2. **Delete or secure the three legacy demo routes** (§13.1) — small, removes real risk.
3. **Get the business answers** on shipping, tax, INR prices and COD (§14.2). Checkout is blocked
   on these and no amount of engineering unblocks it.
4. **Rebuild `/checkout` against the real API** (§13.2). This is the largest piece of genuine
   remaining work and it is pure front-end integration — the server side is done and tested.
5. **Razorpay integration.** Without it no order can progress past `pending`; every order currently
   expires unpaid.
6. **Resend** — the first email customers need is the one confirming the payment that does not yet
   happen, so it follows payment.
7. **Delivery**: start with manual AWB entry (one migration, one admin field, one customer-facing
   tracking line). Move to an aggregator API when manual entry becomes a chore.
8. **Finish the `lib/store` migration** and remove `lib/seed.ts` from the browser bundle.
9. **Add a CSRF layer**, pin the trusted proxy header, configure production cron, deploy to
   staging, and run a real end-to-end SMS test.

---

## 19. Questions I would like a reviewer to answer

1. Is the "refuse rather than guess" posture on shipping/tax correct, or should the system ship a
   configurable default with a loud admin warning instead of being hard-blocked?
2. Is `SameSite=Lax` alone defensible for this threat model, or is a CSRF token mandatory before
   any deploy?
3. The order schema has no shipment entity. Should one be added now (so delivery can be slotted in
   later without a breaking change), or deferred until a courier decision is actually made?
4. Is a 15-minute reservation hold right for a premium fashion store, where carts are considered
   longer and stock is thin? A longer hold protects conversion but starves other buyers.
5. Is the modular-monolith boundary holding, or are `modules/orders` and `modules/inventory`
   already too entangled through `reserveStock(tx)`?
6. Should the placeholder admin pages be deleted rather than left as empty routes that imply
   capability the system does not have?
