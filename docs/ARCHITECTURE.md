# Atlas & Oak — Architecture

Phase 1: engineering foundation. This document is the contract every later
module is expected to follow.

---

## 1. Architectural pattern

**Modular monolith**, deployed as one Next.js application, organised by business
domain rather than by technical kind.

Microservices are not justified here and would be actively harmful: the
operations this system must get right — reserve stock, create an order, commit
payment — are a single transactional unit. Splitting them across services
replaces one ACID transaction with a distributed saga, compensating actions and
an eventual-consistency window during which the platform can oversell. The
module boundaries below are drawn so that extraction *later* is mechanical, if
and when a specific domain's load profile actually demands it.

### Layers

```
┌─────────────────────────────────────────────────────────────────┐
│ Presentation      app/**            RSC pages, route handlers   │
│                   components/**     UI only — no business rules │
├─────────────────────────────────────────────────────────────────┤
│ HTTP boundary     core/http/**      auth, authz, rate limit,    │
│                                     validation, idempotency,    │
│                                     error → envelope            │
├─────────────────────────────────────────────────────────────────┤
│ Application       modules/*/        services: orchestration,    │
│                     *-service.ts    transactions, invariants    │
├─────────────────────────────────────────────────────────────────┤
│ Domain            core/money.ts     pure rules, no I/O          │
│                   modules/*/domain                              │
├─────────────────────────────────────────────────────────────────┤
│ Data access       modules/*/        repositories: SQL lives     │
│                     repository.ts   here and nowhere else       │
│                   modules/*/schema.ts                           │
├─────────────────────────────────────────────────────────────────┤
│ Infrastructure    core/db, core/observability, core/jobs,       │
│                   core/security, core/cache, core/config        │
└─────────────────────────────────────────────────────────────────┘
```

**Dependency rule:** dependencies point downward only. A repository never
imports a service; a service never imports a route handler; nothing in
`core/` imports from `modules/` except the schema barrel and the job registry,
which are composition roots by design.

### Why business logic is not in components

A React component re-renders, runs on two runtimes and is trivially bypassed by
anyone calling the API directly. Pricing, stock and state transitions live in
services so that there is exactly one implementation and the HTTP layer cannot
forget to apply it.

---

## 2. Folder structure

```
app/                      Routes only. Pages are thin; they call services.
  api/v1/**               Versioned HTTP API, grouped by domain
core/
  config/                 env contract + validation, script env bootstrap
  db/                     client, driver selection, transactions, schema barrel
  errors/                 AppError hierarchy — the single error taxonomy
  http/                   route() wrapper, response envelope, idempotency
  jobs/                   queue, runner, job registry
  observability/          structured logger, AsyncLocalStorage request context
  security/               password, session, RBAC, guards, rate limiting
  cache/                  cache tags, TTLs, invalidation
  ids.ts  money.ts  result.ts
modules/
  identity/               users, sessions, RBAC grants, addresses
  sellers/                seller accounts and status history
  catalog/                brands, categories, products, variants
  inventory/              warehouses, balances, reservations, ledger
  cart/                   carts, cart items, wishlists
  orders/                 orders, items, shipments, returns
  platform/               audit, idempotency, jobs, rate limits, coupons, reviews
    <each>/schema.ts      Drizzle tables for that domain
    <each>/repository.ts  SQL
    <each>/*-service.ts   business operations
    <each>/validation.ts  Zod schemas
drizzle/                  generated SQL migrations (committed)
scripts/                  migrate, seed, run-jobs
tests/unit | integration | helpers
docs/
```

Tables are declared inside their owning module so boundaries are visible in the
file tree; `core/db/schema.ts` re-exports them as the flat surface Drizzle Kit
needs.

---

## 3. Request flow

```
Browser
  │
  ├─ RSC page (app/**/page.tsx)
  │     layout guard → getPrincipal() → requireUser/requirePermissionPage
  │     page → service → repository → Postgres
  │
  └─ fetch /api/v1/**
        route() wrapper
          1. runWithContext      request id + correlation id, child logger
          2. resolveSession      cookie → SHA-256 → session+roles+permissions
          3. requirePermission   server-side RBAC
          4. enforceRateLimit    policy per endpoint
          5. Zod parse           body / query / params
          6. withIdempotency     if the operation is a command
          7. handler             → service → repository → Postgres
          8. success()/failure() single envelope, never a raw error
```

Centralising steps 1–8 means a new endpoint cannot *forget* a control: the
control is in the wrapper, not on a checklist.

### Server Actions vs Route Handlers

| Use | When |
| --- | --- |
| **Route Handler** (`app/api/v1/**`) | Anything a non-browser client may call, anything needing an `Idempotency-Key`, anything versioned, anything rate limited by policy. All commands that mutate money or stock. |
| **Server Action** | Progressive-enhancement form posts bound to one page (address edit, profile save). Never for order placement — actions have no stable URL contract, no versioning and no natural place for an idempotency header. |

Database access is never exposed to the browser. Repositories import
`server-only` transitively through the db client, which holds the pool.

---

## 4. Concurrency decisions

| Operation | Strategy | Why |
| --- | --- | --- |
| Reserve stock | Atomic conditional `UPDATE … WHERE on_hand − reserved − safety ≥ qty` | Postgres re-evaluates the predicate after the row lock is released, so a read-then-write race cannot lose an update. Zero rows updated *is* the out-of-stock signal. |
| Multi-line reservation | Deterministic lock order by `(variantId, warehouseId)` | A consistent global order makes a lock cycle impossible, so two carts holding the same two variants cannot deadlock. |
| Oversell backstop | `CHECK (reserved <= on_hand)`, `CHECK (on_hand >= 0)` | Even a bug in application code can only abort a transaction, never oversell. |
| Commit / release | `SELECT … FOR UPDATE` on the reservation rows | Serialises concurrent commit and expiry on the same group. |
| Order creation | One transaction; cart rows locked `FOR UPDATE` | A second tab mutating the cart mid-checkout blocks rather than races. |
| Duplicate submission | `idempotency_records` unique `(scope, key)` | Postgres arbitrates the lease, so it is correct across processes and regions — not just within one Node instance. |
| Cart writes | Optimistic `version` column | A stale client is told to refetch instead of silently clobbering a sibling tab. |
| Catalog edits | Optimistic `version` column | Two sellers' staff editing one product get a conflict, not a lost update. |
| Job claiming | `FOR UPDATE SKIP LOCKED` | Competing consumers take disjoint batches without blocking. |
| Transaction retry | Only SQLSTATE `40001` / `40P01`, max 3, exponential backoff + full jitter | Those two classes mean the transaction rolled back entirely, so re-running is safe by definition. Nothing else is retried. |

**Transaction retry is not duplicate-submission protection.** The first replays
a rolled-back transaction with no surviving side effects; the second stops a
*business operation* from happening twice. They are separate layers on purpose.

---

## 5. Caching

The rule: **nothing that authorises a purchase is ever served from cache.**

| Data | Policy |
| --- | --- |
| Product detail, category, brand pages | `unstable_cache`, tagged, TTL 300s, invalidated on write |
| Navigation / category tree | TTL 900s |
| Inventory availability | **Never cached** — read inside the checkout transaction |
| Cart, orders, sessions, account | **Never cached** — per-user, `dynamic = 'force-dynamic'` |

A cached product page may show a stale "in stock" badge. That is acceptable
precisely because checkout re-reads stock inside a transaction, so the badge
can never authorise anything. A missed invalidation degrades to a stale read
for at most the TTL, never to an incorrect purchase.

Pagination is **keyset**, not `OFFSET`: `OFFSET 50000` makes Postgres walk and
discard 50,000 rows per request, and shifts rows between pages when the
catalogue changes. A cursor on `(created_at, id)` is an index seek at any depth.

---

## 6. Entity relationship diagram

```mermaid
erDiagram
    users ||--o| user_profiles : has
    users ||--|{ phone_identities : "authenticates via"
    users ||--o{ auth_events : "audited by"
    phone_identities }o--o{ otp_challenges : "challenged by (phone_e164)"
    users ||--o{ sessions : opens
    users ||--o{ addresses : saves
    users ||--o{ user_roles : granted
    roles ||--o{ user_roles : assigned
    roles ||--o{ role_permissions : grants
    permissions ||--o{ role_permissions : in

    users ||--o{ sellers : owns
    sellers ||--o{ seller_status_history : logs
    sellers ||--o{ products : lists
    sellers ||--o{ product_variants : stocks
    sellers ||--o{ order_items : fulfils

    brands ||--o{ products : brands
    categories ||--o{ categories : parent_of
    products ||--o{ product_categories : in
    categories ||--o{ product_categories : holds
    products ||--o{ product_variants : has
    products ||--o{ product_images : shows
    products ||--o{ product_attribute_values : described_by
    product_attributes ||--o{ product_attribute_values : defines

    warehouses ||--o{ inventory : stores
    product_variants ||--o{ inventory : counted_in
    product_variants ||--o{ inventory_reservations : held
    product_variants ||--o{ inventory_movements : ledger

    users ||--o{ carts : owns
    carts ||--o{ cart_items : contains
    product_variants ||--o{ cart_items : added_as
    users ||--o{ wishlists : keeps
    wishlists ||--o{ wishlist_items : contains

    users ||--o{ orders : places
    orders ||--o{ order_items : contains
    orders ||--o{ order_status_history : transitions
    orders ||--o{ shipments : dispatched_as
    shipments ||--o{ shipment_items : covers
    order_items ||--o{ shipment_items : shipped_in
    orders ||--o{ returns : returned_by
    returns ||--o{ return_items : covers
    order_items ||--o{ return_items : returned_as

    users ||--o{ reviews : writes
    products ||--o{ reviews : receives
    reviews ||--o{ review_images : illustrated_by

    users ||--o{ audit_logs : acts
    users ||--o{ idempotency_records : submits
```

### Key relationship notes

- `order_items.seller_id` is denormalised from the variant so a marketplace
  order spanning several sellers can be split for fulfilment, and so a seller
  query never has to read another seller's rows to establish ownership.
- Order line items snapshot `product_title`, `sku`, `unit_price`. The catalogue
  may be edited or archived after purchase; an invoice must not change with it.
- `inventory` holds a balance; `inventory_movements` is the append-only ledger
  that produced it. A reconciliation job re-derives one from the other and
  reports drift rather than auto-correcting, so evidence survives.
- `addresses` has a partial unique index enforcing at most one default per
  `(user, type)` — in the database, not in application code.
- `phone_identities.phone_e164` is UNIQUE. That single constraint is what
  guarantees "one phone number must not create multiple accounts", even when
  two verification requests for a brand-new number arrive at the same instant:
  Postgres arbitrates, not application code.
- `otp_challenges` is keyed by phone number, **not** by a user foreign key. A
  challenge must be issuable for a number that has no account yet, and the
  request path must behave identically either way.
- `users` has **no credential column**. `email` is nullable, optional contact
  data with a partial unique index, and is never an authentication factor.

---

## 7. Money

Stored as `numeric(12,2)`; carried in TypeScript as a **branded integer of
minor units**. Floating point is never used for money: `0.1 + 0.2 !== 0.3` in
IEEE-754, and a marketplace rounding tax across millions of line items will not
reconcile. Order-level discounts are apportioned to lines with an explicit
`allocate()` that provably neither loses nor invents a unit.

---

## 8. Observability

- Structured JSON logs with a level threshold; a recursive scrubber redacts
  passwords, tokens, cookies and card data at any depth.
- `AsyncLocalStorage` carries `requestId` / `correlationId` through service,
  repository and job boundaries without threading arguments.
- Every API response — success or failure — echoes `meta.requestId`, so a
  customer can quote it and we can find the exact request.
- `GET /api/v1/health` reports dependency status and returns 503 when degraded.
- The logger is behind an interface; swapping the sink for pino or an OTel
  exporter is a change to `emit`, not to the call sites.

---

## 9. Environments

| | local | test | staging | production |
| --- | --- | --- | --- | --- |
| Database | Docker Postgres 17 | Docker Postgres 17 (separate db) | Neon | Neon |
| `DB_DRIVER` | `node` | `node` | `neon` | `neon` |
| `SMS_PROVIDER` | `console` | recording stub | **required real provider** | **required real provider** |
| Rate limiting | on | on | on | on |
| `AUTH_SECRET` | dev value | test value | required | required |

`AUTH_SECRET` is both the session pepper and the OTP HMAC key. Rotating it
invalidates every live session and every outstanding OTP — which is the correct
emergency response, but not a routine operation.

`core/config/env.ts` validates at startup and **refuses to boot** staging or
production without `DATABASE_URL` and `AUTH_SECRET`.

**Driver note:** `drizzle-orm/neon-http` is deliberately unused. It sends one
HTTP request per statement and cannot run a multi-statement transaction, which
would make `BEGIN … SELECT FOR UPDATE … COMMIT` impossible — exactly what
inventory and order creation require. The WebSocket `Pool` is the production
driver. Migrations always use a direct, unpooled connection.

---

## 10. Authentication

**Phone number + SMS OTP. There is no password anywhere in this system**, and
no email-based credential or recovery path. `users` carries no credential
column at all, so there is nothing for credential stuffing to match and no
dormant password path for anyone to re-enable later.

### Flow

```
POST /api/v1/auth/otp/request
  rate limit by IP  ──┐
  normalise to E.164  │  both axes enforced before any work
  rate limit by phone ─┘
  resend cooldown check (server-side, against the last challenge)
  retire any live challenge for this number   ← only one code valid at a time
  generate 6 digits (crypto.randomInt)
  store HMAC-SHA256(phone:code, AUTH_SECRET)  ← never the code
  hand to SmsProvider (side effect; failure does not fail the request)
  → { phoneMasked, expiresInSeconds, resendAvailableInSeconds }
     identical shape whether or not an account exists

POST /api/v1/auth/otp/verify
  PHASE 1 (own transaction — commits its bookkeeping)
    SELECT … FOR UPDATE on the newest live challenge
    expired?        → lock it, return verdict
    hash mismatch?  → attempts += 1, lock at ceiling, return verdict
    match           → UPDATE … WHERE consumed_at IS NULL AND NOT locked
                      AND expires_at > now()  ← atomic consumption
  PHASE 2 (own transaction)
    resolve or provision the account
    revoke ALL existing sessions           ← rotation
    mint a new session, set httpOnly cookie
  → { userId, isNewAccount, roles, redirectTo }
```

**Why two phases.** The attempt counter and lock-out flag are written on the
*rejection* path. If they shared a transaction with the caller's failure, the
rollback would erase them and the per-challenge attempt ceiling would be
decorative — an attacker would get unlimited guesses at a six-digit code inside
the validity window. Phase 1 therefore commits its bookkeeping and *returns* a
verdict rather than throwing. This was caught by an integration test, not by
review.

If phase 2 fails the code is already spent and the user requests a new one. No
account is half-created and no session exists: failing closed is correct here.

### Why these choices

| Decision | Reasoning |
| --- | --- |
| HMAC-SHA256 with a pepper, not a slow KDF | A six-digit code has ~20 bits of entropy; no hash cost makes that search hard for anyone holding the pepper. A slow KDF would only hand an attacker CPU exhaustion on an unauthenticated endpoint. Brute force is bounded by the attempt ceiling, the 5-minute expiry and the rate limiter. The pepper (in the environment, not the database) is what makes a database dump insufficient. |
| Phone bound into the digest | A hash captured for one number cannot be replayed against a challenge issued for another. |
| No separate register endpoint | A first-time number is provisioned on first successful verification. Two endpoints would mean one of them reveals whether a number is registered — exactly the enumeration oracle being avoided. |
| Identical response for known and unknown numbers | `/otp/request` must not be an account-existence oracle. Same shape, same fields, same status. |
| One error message for every rejection reason | "No challenge", "wrong code", "expired" and "locked" all return the same `UNAUTHENTICATED` message. |
| Session rotation on every verification | An attacker holding a session from a previous device loses it the moment the owner re-verifies. |
| E.164 as the only stored form | `+91 98765 43210`, `09876543210` and `+919876543210` are one identity. Storing the raw input would invite a second, un-normalised lookup path and defeat the UNIQUE constraint. |
| Mobile-line check | A landline can never receive the SMS; accepting one creates an account that can never sign in again. |

### Role assignment

Provisioning grants `customer` and nothing else. No role is read from the
request anywhere on the authentication path, so **a customer self-granting
seller or admin is not expressible** — not merely rejected. Seller and admin
grants are written by administrative flows only.

Staff use the same login form; what separates an administrator from a customer
is the role grant resolved server-side after verification, never a different
credential.

### SMS provider

Authentication depends on the `SmsProvider` interface, never on a vendor SDK.
Delivery is a side effect of `requestOtp`, not a step inside verification, so a
provider outage degrades delivery without breaking the ability to verify a code
already in a customer's hand. See §12 for the Fast2SMS integration.

### OTP lifecycle

| Stage | Rule |
| --- | --- |
| Validity | `OTP_TTL_SECONDS` (default 300) |
| Attempts | `OTP_MAX_ATTEMPTS` (default 5), then the challenge locks permanently |
| Resend | `OTP_RESEND_COOLDOWN_SECONDS` (default 60) |
| Supersession | Requesting a new code retires every live challenge for that number |
| Retention | Spent rows deleted after 24h by `identity.purge_otp_challenges`; `auth_events` keeps the durable record |

### Rate limiting

| Policy | Limit | Window | Purpose |
| --- | --- | --- | --- |
| `otp_req_phone` | 5 | 1h | SMS-bombing a victim; burning our SMS spend |
| `otp_req_ip` | 20 | 1h | Enumeration from one host |
| `otp_verify_phone` | 10 | 15m | Brute force against one number |
| `otp_verify_ip` | 50 | 15m | Distributed guessing from one host |

Both axes are enforced; either can reject. The phone key is the *normalised*
number, so varying the spelling does not reset the budget.

---

## 11. Authentication routes

| Route | Purpose | Guard |
| --- | --- | --- |
| `/login` | Phone entry → OTP entry | Redirects if already signed in |
| `/register` | Same flow, different copy | Redirects if already signed in |
| `/verify-otp` | Standalone verification | Number is re-entered, never taken from the query string |
| `/auth/callback` | Post-auth landing, routes by role | Resolves an existing session; never creates one |
| `/account` | Customer area | `requireUser` |

| Endpoint | Auth | Rate limit | Notes |
| --- | --- | --- | --- |
| `POST /api/v1/auth/otp/request` | none | IP + phone | Enumeration-safe response |
| `POST /api/v1/auth/otp/verify` | none | IP + phone | Atomic consumption, session rotation |
| `POST /api/v1/auth/logout` | optional | — | Revokes the session, clears the cookie |
| `GET /api/v1/auth/session` | optional | — | Resolved principal + permissions |

`/verify-otp` deliberately does not accept the number as a query parameter:
that would leak it into browser history, referrer headers and server logs, and
would let an attacker pre-fill a victim's number on a phishing page.

### Session management

Opaque 256-bit token in an `httpOnly`, `secure`, `sameSite=lax` cookie; only
its SHA-256 digest is stored. Stateful rather than JWT so that suspending an
account takes effect immediately. Sliding expiry is throttled to one write per
hour. Rotated on every authentication; revoked individually or in bulk.

---

## 12. Fast2SMS integration

Fast2SMS is the configured SMS provider. It is used for **delivery only** —
Atlas & Oak generates, stores and verifies every OTP itself.

### Provider abstraction

```
core/sms/types.ts            SmsProvider, SmsMessage, SmsResult
core/sms/index.ts            registry + sendSms() (never throws)
core/sms/mock-provider.ts    MockSmsProvider    — development and tests
core/sms/fast2sms-provider.ts Fast2SmsProvider  — DLT transactional route
```

`modules/identity/otp-service.ts` calls `sendSms()` and nothing else. The word
"fast2sms" appears in exactly one implementation file and one registry entry;
swapping to Twilio, AWS SNS or Gupshup is a new file plus one registry line, with
no change to authentication logic.

`SmsMessage` carries both `body` (free text) and `variables` (template values)
so a free-text provider and a template provider can share one interface without
either leaking into the authentication service.

### Verified API contract

Confirmed against the official documentation at `docs.fast2sms.com` on
**11 December 2026**. No endpoint, field or response shape below is inferred.

| | |
| --- | --- |
| Endpoint | `POST https://www.fast2sms.com/dev/bulkV2` |
| Auth | `Authorization: <API_KEY>` — raw key, **no** `Bearer` prefix |
| Body | `{ route: "dlt", sender_id, message, variables_values, numbers }` |
| `message` | a DLT **Message ID**, not message text |
| `variables_values` | pipe-separated template values |
| `numbers` | 10-digit Indian mobile |
| Success | `{ return: true, request_id: string, message: string[] }` |
| Failure | `{ return: false, status_code: number, message: string }` |

Sources: `reference/dlt-sms-single`, `reference/authorization`,
`reference/error-code-list`.

**Response validation.** A 2xx status alone is not treated as success —
Fast2SMS signals failure with `return: false` in the body, so the body is the
authority. Acceptance is reported as `accepted`, never `sent` or `delivered`:
the API acknowledges acceptance for delivery, not handset receipt. See §13.

**Error handling.** 30 documented status codes are classified permanent vs
retryable; permanent failures are never retried because a retry burns quota
with no chance of a different outcome. Codes needing an operator (415 account
blocked, 416 no balance, 430/431 key dead, 996/998/999 account not activated)
are logged at `error` with `needsOperator: true`. A 10-second timeout bounds
the request so a slow provider cannot hang a sign-in; network errors, timeouts
and non-JSON bodies all produce a failed `SmsResult` rather than an exception.

### Why not the Fast2SMS OTP API

Fast2SMS also exposes `POST /dev/otp/send` and `POST /dev/otp/verify`, which
generate **and verify** codes server-side. We evaluated and rejected that mode:

1. **Undocumented security semantics.** The verify page states only that there
   is a "limited number of verification attempts" — no number, no expiry
   default, no explicit single-use guarantee. Account-takeover defence cannot
   rest on unspecified third-party behaviour.
2. **Availability coupling.** Delegating verification makes a Fast2SMS outage
   a total sign-in outage, even for a code already in the customer's hand.
   Today delivery and verification are independent.
3. **India-only.** `mobile` is documented as `^[0-9]{10}$`. Our identities are
   E.164 and the product supports international numbers.
4. **It removes little.** Local rate limiting, audit, account provisioning and
   session issuance are needed either way, so the "duplication" avoided is one
   hash comparison — in exchange for the three costs above.

Switching later is contained: implement the two calls in `Fast2SmsProvider`,
make `otp_challenges.code_hash` nullable, and branch in `verifyOtp`.

### Configuration

| Variable | Required | Purpose |
| --- | --- | --- |
| `SMS_PROVIDER` | yes | `mock` or `fast2sms` |
| `SMS_MOCK_MODE` | no | `true` forces mock; **refused outside development** |
| `FAST2SMS_API_KEY` | prod | Dashboard → Dev API / Settings → API Key |
| `FAST2SMS_SENDER_ID` | prod | 3–6 letters, DLT-approved |
| `FAST2SMS_MESSAGE_ID` | prod | DLT Message/Template ID — not text |
| `FAST2SMS_BASE_URL` | no | Test override |

The key is read only by `core/sms/fast2sms-provider.ts`, never prefixed
`NEXT_PUBLIC_`, never returned in a response, and never logged. Logs carry a
masked number, the status code and the request id only.

The registered DLT template must contain **exactly one** `{#var#}` placeholder,
which receives the OTP. A different count returns error 434.

### Development vs production

**Development** — `SMS_MOCK_MODE=true`. Nothing is sent and no credit is spent.
Retrieve a test OTP three ways: the `MOCK SMS` block on the server console; the
`devCode` field in the `/api/v1/auth/otp/request` response; or the
"Development only" notice in the verification UI. `devCode` is omitted when
`APP_ENV=production`.

**Production** — `SMS_PROVIDER=fast2sms`, `SMS_MOCK_MODE=false`, all three
credentials present. `core/config/env.ts` **refuses to boot** if mock delivery
is enabled or a credential is missing. There is no silent fallback: an
unconfigured provider returns a failed `SmsResult`, it does not quietly use the
mock. All four guards are verified by test.

### Production activation — NOT satisfied by code

Fast2SMS will not deliver in production until the **account** satisfies:

| Requirement | Evidence |
| --- | --- |
| DLT entity, sender ID and template registration (TRAI mandate) | `reference/dlt-sms` requires a DLT-approved sender ID and a Message ID from DLT Manager |
| Website / business verification | error **996** — "complete website verification" |
| At least one paid transaction ≥ ₹100 | error **999** — "You need to complete one transaction of 100 INR or more before using API route" |
| DLT route enabled on the account | error **998** — "Route is blocked in your account, use DLT SMS route" |
| Recipient not on the Fast2SMS DND list | error **427** |

Error 999 means **free trial credits do not unlock the API route** — a paid
transaction is a documented prerequisite.

**No SMS has been delivered to a real handset by this codebase. Every test runs
against a stubbed `fetch`.** Until an end-to-end send succeeds against the live
API with a real DLT template, Fast2SMS must be treated as integrated but
unverified.

---

## 13. Delivery status and delivery reports

### Status model

`SmsResult` has exactly two members — `accepted` and `failed`. There is no
`sent` and no `delivered`, because **no SMS gateway can confirm handset
receipt synchronously**. The HTTP response says only that the request was
accepted. Conflating the two is how a system ends up telling a customer "we
sent you a code" when the carrier dropped it.

`otp_challenges.delivery_status` is a Postgres enum, not the free-text varchar
it used to be:

| State | Meaning | Set by |
| --- | --- | --- |
| `pending` | challenge created, not yet handed to a provider | insert default |
| `provider_accepted` | provider returned a request id. **Not delivered.** | `requestOtp` |
| `delivered` | a delivery report confirmed handset receipt | DLR only |
| `failed` | provider rejected it, or a report said it failed | either |
| `unknown` | accepted, but no report arrived within the window | sweeper job |

`unknown` is a deliberate terminal state. Leaving rows stuck in
`provider_accepted` forever would make the delivery dashboard silently
overstate how many messages actually landed; "we never found out" is a real
outcome and support needs to see it.

The migration that introduced the enum remaps the legacy `sent`/`queued`
values first — casting without that step fails with
`invalid_text_representation` on any pre-existing row.

### Delivery reports — two independent paths

| | Webhook | Polling |
| --- | --- | --- |
| Direction | Fast2SMS → us | us → Fast2SMS |
| Endpoint | `POST /api/v1/webhooks/sms/fast2sms/{token}` | `GET /dev/dlr/{request_id}` |
| Authenticated | **No** (see below) | Yes — our API key |
| Latency | real time | on demand |
| Use | primary | reconciliation and dispute |

Both verified against `docs.fast2sms.com/reference/{sms-webhook,delivery-fetch-api,fetch-delivery-reports}`
on 11 Dec 2026. The webhook payload is the documented **Standard** format
(24 fields); the only documented status values are `delivered` and `failed`,
and anything else maps to `unknown` rather than being guessed at.

### Webhook authenticity — a real limitation

**Fast2SMS supports no webhook signature, HMAC, bearer token, shared secret or
configurable header.** The dashboard exposes only URL, method and encoding.
There is therefore no way to cryptographically prove a request came from them.

Three compensating controls, in increasing order of importance:

1. **Secret URL path segment** (`SMS_WEBHOOK_TOKEN`, ≥24 chars), compared in
   constant time. This is the only authentication channel the provider offers.
   It is a capability URL — it leaks if the URL leaks — so it is rotatable and
   never logged. A wrong token returns **404, not 401**, so a prober does not
   learn the path exists.
2. **Per-message HMAC.** `udf1`/`udf2` are values *we* set when sending and the
   provider echoes back. We send the challenge id and an HMAC of it keyed with
   `AUTH_SECRET`. A forger cannot produce a valid HMAC. This proves the
   *message* was ours — not that *this request* came from Fast2SMS — so events
   are recorded with an `authenticated` flag rather than being trusted.
3. **Blast-radius containment.** The ingest path writes to `delivery_*` columns
   and nothing else. It **cannot** authenticate anyone, consume/extend/unlock/
   revive a challenge, create a session, or touch `consumed_at`, `attempts`,
   `locked_at`, `expires_at` or `code_hash`.

Control 3 is the actual mitigation: 1 and 2 raise the cost of forgery, only 3
bounds the damage. The worst a successful forgery achieves is a wrong delivery
status on an operations dashboard. This is verified by test — forged events of
every shape are thrown at a live challenge and the OTP still verifies normally.

### Duplicates and ordering

Fast2SMS retries: `post_attempt` is in the payload. No ordering guarantee is
documented. Both are handled:

- **Duplicates** — `sms_delivery_reports.event_fingerprint` is UNIQUE and the
  insert is `ON CONFLICT DO NOTHING`. The fingerprint deliberately **excludes**
  `post_attempt`, which increments across retries of the same logical event;
  including it would make every retry look new and defeat the constraint.
- **Ordering** — a report is applied only when its provider-reported timestamp
  is strictly newer than the last applied one. A late-arriving older event is
  recorded with `ignored_reason = 'stale_event'` and changes nothing.
- **Unknown request ids** — recorded with a null `challenge_id` for forensics,
  never applied. The endpoint still returns **200**, because retrying a report
  we deliberately rejected only generates load.

No OTP is ever written to a report. The DLR payload carries no message text,
our correlation fields carry an id and an HMAC, and the stored copy is
restricted to an allow-list of documented fields so a forged payload cannot
smuggle unbounded data into storage.

---

## 14. International phone numbers

Our identity model is E.164 and supports international numbers. **The
Fast2SMS DLT route does not**: `numbers` is documented as a 10-digit Indian
mobile.

Numbers are **never silently converted or truncated**. A non-`+91` destination
is refused in the adapter before any HTTP call, the challenge is recorded as
`failed` with `unsupported_destination_country`, and the number is stored
intact in E.164. Verified by test for `+44` and `+1`.

The practical consequence today: **a non-Indian customer cannot sign in.**
They can request a code and nothing will arrive. Two strategies, neither
implemented pending your decision:

### Strategy A — launch India-only

Gate at the edge: restrict the country selector to India, and reject
non-Indian numbers at `requestOtp` with a clear message rather than issuing a
challenge that can never be delivered.

- **Cost:** ~half a day. No new vendor, no new spend.
- **Pros:** honest UX, no dead-end sign-ins, no second contract or DLT burden.
- **Cons:** closes international markets until reversed.
- **Reversible:** entirely — strategy B layers on top without rework.

### Strategy B — second provider for international destinations

The abstraction already supports this. Add a `RoutingSmsProvider` that picks a
downstream adapter by country code: `+91 → Fast2SMS`, everything else → an
international provider (Twilio, AWS SNS, Vonage). `SmsProvider` and the
authentication service are unchanged.

- **Cost:** ~2 days of engineering, plus a second vendor contract and spend.
  International SMS is materially more expensive per message than Indian DLT.
- **Pros:** opens all markets; failover if one provider degrades.
- **Cons:** two vendors to operate, two sets of credentials, two delivery-report
  formats, and a second deliverability profile to monitor.

**No second paid provider has been implemented — that needs your approval.**

My recommendation: **A now, B when international demand is real.** Launching
India-only is honest and cheap; adding routing later costs the same two days
whether done now or in six months, and avoids paying for a provider before
there is traffic to justify it.

---

## 15. Fast2SMS production readiness checklist

Legend — **[D]** confirmed in the official documentation ·
**[A]** account-specific, must be verified in your dashboard · **[T]** testable
only with live credentials.

| # | Requirement | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Fast2SMS account created and active | **[A]** | error **415** "Account Disabled or Blocked" |
| 2 | Website / business verification complete | **[D]** required | error **996** "complete website verification" |
| 3 | Minimum one paid transaction ≥ ₹100 | **[D]** required | error **999** "You need to complete one transaction of 100 INR or more before using API route" |
| 4 | DLT entity registration (TRAI mandate) | **[D]** required | DLT route requires an entity-registered sender and template |
| 5 | Sender ID registered and approved, 3–6 letters | **[D]** required | `sender_id` documented as "DLT-approved Sender ID"; errors **406**, **500** |
| 6 | OTP template registered, **exactly one** `{#var#}` | **[D]** required | `message` is a Message ID from DLT MANAGER; errors **424**, **425**, **434** |
| 7 | DLT route enabled on the account | **[A]** | error **998** "Route is blocked in your account, use DLT SMS route" |
| 8 | API key generated; permissions allow the SMS API | **[A]** | errors **412**, **430**, **431**, **433** |
| 9 | API key IP allowlist includes production egress IPs | **[A]** | error **432** "Request IP is not allowed for this API key"; **414** IP blacklisted |
| 10 | Wallet funded for expected volume | **[A]** | error **416** "insufficient wallet balance" |
| 11 | Webhook created: URL + POST + JSON + Standard payload | **[D]** supported | `reference/sms-webhook` |
| 12 | `SMS_WEBHOOK_TOKEN` generated and embedded in the webhook URL | implemented | startup refuses `fast2sms` without it |
| 13 | Production env: `SMS_PROVIDER=fast2sms`, `SMS_MOCK_MODE=false`, all three credentials | implemented | startup validation, verified by test |
| 14 | Real-device OTP delivery test | **[T] NOT DONE** | requires 1–10 above |
| 15 | DLR webhook observed end to end against a real send | **[T] NOT DONE** | requires 11 and 14 |
| 16 | DLR polling response schema confirmed | **[T] NOT DONE** | schema published only as a screenshot; parser reads defensively |

Items 1–10 are **account and regulatory prerequisites that no code can
satisfy.** Items 11–13 are done. Items 14–16 are blocked on 1–10.

**Trial credits do not unlock the API route.** Error 999 documents a paid
transaction of ≥ ₹100 as a prerequisite, so free trial credit cannot be used to
validate this integration.

### Rotating the webhook token

Generate `openssl rand -hex 24`, set `SMS_WEBHOOK_TOKEN`, update the webhook
URL in the Fast2SMS dashboard, deploy. Reports posted to the old URL are
rejected with 404 and lost — delivery status for messages in flight becomes
`unknown`, which is why rotation should be done in a quiet window.
