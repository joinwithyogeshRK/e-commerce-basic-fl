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

---

## 16. Catalogue: single-brand model

Atlas & Oak owns and sells every product. There are no sellers, no seller
registration, no seller dashboard and no commission or settlement model.

The Phase 1 schema was built for a marketplace. `products.seller_id` was
`NOT NULL`, which made it impossible to create a product without first
inventing a seller, and `order_items`, `shipments`, `returns`, `warehouses`,
`user_roles` and `audit_logs` all carried a seller dimension that nothing
would ever populate. Migrations `0003` and `0004` remove it:

| Migration | Contents |
|---|---|
| `0003_catalog_single_brand_additive` | Adds catalogue columns, collections, three enums, CHECK constraints, partial unique indexes, the FTS column and its GIN index. Drops `seller_id` from the tables that gained nothing. |
| `0004_drop_seller_domain` | Drops `sellers`, `seller_status_history`, `products.seller_id`, `product_attributes.is_variant_defining` and the `seller_status` enum. |
| `0005_search_english_and_trigram` | `pg_trgm`, rebuilds `search_vector` on the `english` config, recreates both search indexes. |

The split is deliberate. `drizzle-kit generate` cannot tell a rename from a
create-plus-drop and blocks on an interactive prompt when a diff contains
both, so each migration was made unambiguous: `0003` adds, `0004` removes.
It is also the safer deployment order — `0003` is backward compatible with
the previous code, so it can ship first and be verified before anything is
dropped.

`product_status` still contains `pending_review`. It is unreachable: the
transition table in `product-service.ts` cannot produce it. Removing an enum
value requires recreating the type and rewriting every dependent column under
an ACCESS EXCLUSIVE lock, which is real downtime for no behavioural gain.

### RBAC

`SELLER` and `SELLER_STAFF` are replaced by a single `CATALOG_MANAGER`:

| Role | Catalogue capability |
|---|---|
| `CATALOG_MANAGER` | create, edit, publish, archive, categories, collections, media |
| `ADMIN` | the above plus `PRODUCT_DELETE` and `BRAND_WRITE` |
| `SUPPORT` | read any product |
| `CUSTOMER` | none |

Deletion is deliberately not granted to a catalogue manager: it is the one
catalogue action that detaches a row from order history.

---

## 17. Catalogue data model

```
brands (exactly one row)
  └── products ──┬── product_variants      the purchasable unit, holds price
                 ├── product_images        references only, never bytes
                 ├── product_categories ── categories (self-referencing tree)
                 ├── product_attribute_values ── product_attributes
                 └── collection_products ── collections
```

**Product vs variant.** A product is a merchandising unit; it has no sellable
price. A variant is what a customer buys and is where `price` lives.
`products.min_price` / `max_price` / `on_sale` are denormalised from active
variants so a listing can sort and filter without a join. They are a cache,
and `recomputeProductPricing()` rebuilds all three inside the same
transaction as every variant write — they are never assigned by a caller.

**Variant options vs attributes.** `variants.options` holds what the customer
*chooses* (`{size, color}`). `product_attribute_values` holds what the
customer *reads* (material, fit, care). `attribute_scope` makes the
distinction explicit so a spec can never render as a buyable choice.

**Categories** are a taxonomy; a product has exactly one primary category,
enforced by a partial unique index. `path` is a materialised ancestor chain
(`/men/clothing/shirts`) so a subtree resolves in one indexed prefix scan
instead of a recursive CTE per request; `depth` is derived from it and capped
at 6 levels by a CHECK. Any parent or slug change rewrites the whole subtree
in the same transaction.

**Collections** are merchandising and are expected to overlap.

### Invariants enforced by the database

| Constraint | Guarantees |
|---|---|
| `products_publishable_fields` | an active product has a publish date, a description and a price |
| `products_price_range_ordered` | `max_price >= min_price` |
| `products_archived_consistency` | an archived product has an archive date |
| `product_variants_compare_at_above_price` | a "sale" always saves something |
| `product_variants_sku_uq` (partial) | SKUs unique among live rows; freed by deletion |
| `product_categories_one_primary_uq` | exactly one primary category |
| `product_images_one_primary_uq` | at most one primary image |
| `categories_depth_bounded` / `categories_not_own_parent` | the tree stays a tree |

Rules that span sibling rows cannot be expressed as a CHECK and live in the
service layer instead: a published product must keep at least one active
variant, and a category holding products cannot be deleted.

---

## 18. Catalogue concurrency

**Optimistic locking.** `products` and `product_variants` carry `version`.
Updates compare it inside the `WHERE` clause, so the check and the write are
one atomic statement; a stale version matches no row and returns 409 naming
both versions. Reading the version and comparing it in JavaScript would
reintroduce the race it exists to close.

**Slug allocation** inserts and reacts to `23505` rather than checking
first — a `SELECT`-then-`INSERT` is a time-of-check/time-of-use race, and the
unique index is the only authority. Each retry runs its **own** transaction:
a unique violation aborts the transaction it occurs in, so retrying inside it
fails with `25P02`.

**SQLSTATE extraction.** Drizzle wraps driver errors in `DrizzleQueryError`
and puts the pg error on `.cause`. `sqlState()` and `violatedConstraint()` in
`core/db/transaction.ts` walk that chain. Before this phase they read `.code`
directly and always found nothing, which meant `isRetryableDbError()` always
returned false and **serialization failures were never retried**.

---

## 19. Catalogue search

Postgres only. No Elasticsearch, no Algolia.

1. **Full text** — a stored generated `tsvector` with weights
   (title `A`, summary `B`, body `C`) on the `english` configuration, backed
   by a GIN index. A generated column rather than a trigger: it cannot drift
   from its inputs. `english`, not `simple`, so the stemmer folds plurals —
   with `simple`, "shirts" returns nothing for "Linen Shirt".
   **Every query site must name the same configuration**; a vector built with
   one and queried with another silently matches nothing.
2. **Trigram fallback** — `pg_trgm` similarity on the title, used only when
   full text returns nothing. "linnen shrit" shares no lexeme with
   "Linen Shirt" and full text cannot match it at any rank. The result is
   labelled `fuzzy` so the UI can say "showing closest matches" rather than
   implying an exact hit.

The two passes are sequential, not blended: `similarity()` and `ts_rank()`
are not comparable, and merging them produces an order that means nothing.

**Why not an external search service.** At this catalogue's size the GIN
index answers in single-digit milliseconds. A search service adds a second
datastore to keep in sync, a new failure mode and a bill. Revisit when:
catalogue size passes ~100k products; p95 search latency passes ~150ms; or
the business needs synonyms, per-user ranking or merchandised result ordering
that SQL cannot express.

**Pagination is keyset, never OFFSET.** OFFSET makes the database walk and
discard every skipped row, and a row inserted mid-browse shifts every later
page by one — the reader sees an item twice or never. Each sort pairs its key
with `id` so the ordering is total; price ties are common and would otherwise
have no stable order. Cursors are base64url, **not** a security boundary:
they are re-validated on the way in, so a forged cursor can produce a wrong
page but never an invalid query.

---

## 20. Catalogue media

`product_images` stores **references only**. Image bytes in Postgres bloat
every backup, defeat CDN caching and cannot be transformed on the fly.

**No storage provider is configured, so uploads are not implemented.** There
is no upload endpoint. An administrator supplies a URL that is already
hosted, and `mediaUrlSchema` restricts it to `http(s)` so a stored
`javascript:` or `data:` URL can never reach an `href`/`src`. `storage_key`
is reserved for the object key once a provider exists.

---

## 21. Catalogue visibility and SEO

`liveProduct()` in `repository.ts` is the single definition of "a customer
may see this" (`status = 'active' AND deleted_at IS NULL`). Listings, search,
suggestions, collections, related products and the sitemap all route through
it, so a draft cannot leak by anyone forgetting a `WHERE` clause. The public
detail path returns **404** for a draft, never 403: confirming that a draft
exists at a guessed slug leaks the upcoming catalogue.

- Canonical URLs are absolute and built from `APP_BASE_URL`, never from the
  request `Host` header, which is attacker-controllable.
- Filtered listing permutations canonicalise to the unfiltered page.
- `/search` is `noindex`; the sitemap omits it and every filter permutation.
- `robots.txt` disallows everything when `APP_ENV !== 'production'`.
- Product JSON-LD **omits `availability` entirely**. Inventory is not modelled
  until Phase 4, and claiming `InStock` for something that might not be is a
  misstatement to shoppers and to Google.
- `aggregateRating` is emitted only when real reviews exist.

---

## 22. Catalogue caching

**No catalogue read is cached.** Every storefront page renders dynamically
and queries Postgres per request, so the storefront is fresh by construction.

An earlier revision of this section claimed tag-based caching was active. It
was not: the invalidation half was wired at every admin write path, but
`cached()` was never applied to a single read, so every `revalidateTag` call
targeted a tag no entry carried. The caching helpers and TTL constants have
been removed; `modules/catalog/cache.ts` now holds only the tag definitions
and the three invalidators.

They are kept because they are correct and already called from every write
path. When a read is eventually cached — the category tree and the PDP are
the obvious first candidates, being read-heavy and rarely changed — it tags
itself and those calls begin to have an effect, with no change to any write
path.

Caching will be added when a measurement shows a specific read needs it, not
to justify the abstraction. Deliberately out of scope regardless: anything
behind authentication, the admin area, and search.

---

## 23. Catalogue development seed

`scripts/seed-catalog.ts` creates eight fabricated products. **It is not
production data** and refuses to run unless `APP_ENV` is `local` or `test`.
One product is left as a draft on purpose: its absence from every storefront
surface is what the visibility tests assert.

---

## 24. Purchasable options

A variant's `options` is free-form JSON. The storefront discovers dimensions
from the data rather than naming them, so every shape works without code
changes:

| Product | `options` | Rendered |
|---|---|---|
| T-shirt | `{size, color, colorHex}` | Size buttons + colour swatches |
| Watch | `{strap}` | Strap buttons |
| Necklace | `{length}` | Length buttons |
| Wallet | `{color, finish}` | Swatches + finish buttons |
| Scarf | `{}` | No selector |

`modules/catalog/variant-options.ts` is pure and framework-free:

- `buildOptionDimensions` — discovers dimensions from **active** variants only,
  in merchandised order. `colorHex` is display metadata and is never a
  dimension; a colour dimension renders as a swatch only when the data
  actually carries a hex, otherwise as text.
- `resolveVariant` — requires an exact match on every dimension in both
  directions. A partial selection, an unstocked combination, or two variants
  sharing a tuple all return `null`. It never returns a near match: that is
  how a customer ends up buying a size they did not choose.
- `reachableValues` — powers disabling rather than hiding, so a shopper can
  see that Cobalt has no M rather than wondering where M went.
- `initialSelection` — pre-selects only dimensions with exactly one value;
  it never picks between real alternatives.

The Add button is inert until `resolveVariant` returns a variant, and the
price, SKU and gallery all read from that same resolved object — so what is
displayed and what is added to the bag cannot diverge.

Cart lines carry `variantId`, `sku` and the exact option tuple. `color`/`size`
remain for the pre-catalogue cart markup; `optionLabel` supersedes them.

---

## 25. Products with nothing to choose

A one-size scarf still needs a variant: price lives on the variant because the
variant is what a customer buys and what stock is held against.

`ensureDefaultVariant` creates exactly one option-less variant with a real
unique SKU (derived from the slug) and its own price. It is a genuine variant
— ordinary inventory, ordinary reservations, ordinary pricing — not a
placeholder, and it takes no shortcut around any of them.

It is **idempotent**: if the product already has any live variant, that one is
returned and nothing is created, so a retry, a double-click or a replayed job
cannot produce a second default. The check and the insert share a transaction,
and the partial unique index on SKU is the backstop. The price of an existing
variant is never silently rewritten by a retry.

A caller-supplied SKU that collides is rejected rather than renamed; a derived
SKU retries with a numeric discriminator.

---

## 26. RBAC drift

`resolveSession` reads permissions from `role_permissions`. `ROLE_PERMISSIONS`
in code is the intent; the table is the authority. Nothing compared them until
`core/security/rbac-sync.ts`.

When first run against the development database it found **22 missing grants**
(the entire `catalog_manager` role had none, so the role was inert) and
**14 obsolete grants**, including `sellers:seller.read_own` and
`orders:order.read_seller` still granted after the seller domain was removed.

- `npm run rbac:sync` — report only, the default
- `npm run rbac:sync -- --check` — exit non-zero on drift (the CI gate)
- `npm run rbac:sync -- --apply` — add missing, revoke obsolete, in one
  transaction

Reconciliation is never automatic: granting administrator permissions as a
side effect of a process starting is the exact failure this exists to prevent.
Roles absent from `ROLE_PERMISSIONS` are reported as `unknownRoles` and never
modified, so a role belonging to another concern cannot be stripped.

`verifyRbacIntegrityOnce()` runs the check once per server process from the
admin layout. It is deliberately **not** in `instrumentation.ts`: Next compiles
that file for the Edge runtime too, and tracing `pg` through it fails to
resolve `fs`, which poisons the module graph and makes every page 500 — this
was observed, not theorised.

---

## 27. INR migration — pending business input

Every `currency` column defaults to `'INR'` and all production-facing
catalogue surfaces pass the product's own currency explicitly.

The development seed remains **USD** because its prices are fabricated. The
currency code cannot be flipped without the numbers: a `148.00` hoodie would
become ₹148. Converting at an exchange rate would invent prices just as surely
as typing new ones.

The migration is blocked on confirmed INR price points. Once supplied it is
one transaction: update `products.currency`/`product_variants.currency` and
the `numeric` values together, re-run `recomputeProductPricing`, and change
the `money()` default in `lib/format.ts` in the same change. Rollback is
re-running the seed.

Until then `lib/format.ts` keeps its USD default, because 34 call sites in the
pre-catalogue cart, checkout, orders and assistant screens render USD-scale
values from `lib/seed.ts`. Flipping the default would mislabel all of them.

---

## 28. Inventory operations

Stock is tracked per **purchasable variant**, in one warehouse.

### The one availability definition

```
AVAILABLE TO SELL = on_hand − reserved − safety_stock, floored at zero
```

Expressed once in `modules/inventory/availability.ts` as SQL, and used by the
reservation path, the admin list, the low-stock view and the summary. An
availability that means one thing at checkout and another on screen is how a
customer is told something is in stock and then refused at payment.

The schema comment previously read `Available = onHand - reserved`, omitting
safety stock and disagreeing with the code. Corrected.

### Primary warehouse

`resolvePrimaryWarehouseId()` returns the single active warehouse and
**refuses** if there are none or more than one. Picking "the first active
warehouse" would silently route a receipt to an arbitrary site the day a
second is created. Multi-warehouse operations are out of scope; this function
is the single place that changes when they arrive.

### Operations

| Operation | Movement reason | Guard |
|---|---|---|
| Receive | `receipt` | variant live; `INSERT … ON CONFLICT DO UPDATE` increments atomically |
| Adjust | `manual_adjustment` | signed, non-zero, mandatory reason + note; `on_hand + delta >= reserved` |
| Write off | `shrinkage` | mandatory note; `on_hand − qty >= reserved` |

Every one commits its balance change and its ledger movement in a single
transaction, with the audit row. None of them touches `reserved`: a damaged
write-off that would eat a customer's hold is **refused**, never silently
released — cancel the order explicitly instead.

Decreases are guarded in the `WHERE` clause rather than pre-checked, so
Postgres re-evaluates the predicate against the committed row under lock.
Two concurrent decreases cannot jointly breach a reservation.

Idempotency is applied by `route()`, which leases the `Idempotency-Key`
before the handler runs. A retried receipt replays rather than double-counting.

### Movement ledger

Append-only. No update or delete endpoint exists, and none will: a correction
is a new compensating movement, which leaves the error and the fix both
visible. `balanceAfter` is a window function over the partition, not a stored
column — it cannot drift, and it stays correct under filtering and paging.

### Low stock

`reorder_point > 0 AND available <= reorder_point`. Compared against sellable
availability, not raw on-hand, because stock already promised cannot be sold
again. The `> 0` term matters: the column defaults to 0, so without it every
sold-out variant would be "low stock" whether or not a threshold was ever set.

### Reconciliation — two defects fixed

`reconcileInventoryBalances` re-derives both balances from the ledger and
**reports**. It does not repair: silently rewriting a balance destroys the
evidence of whatever wrote the wrong number.

Two bugs made it incapable of its job:

1. The correlated subqueries rendered as `m.variant_id = "variant_id"`, which
   inside `FROM inventory_movements m` resolved to the **inner** table — the
   condition was `m.variant_id = m.variant_id`, always true, so every row was
   compared against the sum of the entire movements table.
2. `ledgerOnHand` was computed and never compared; only `reserved` was
   checked. On-hand drift — the case that loses money — went undetected.

Now wired into `scripts/run-jobs.ts --seed` as `recurring:reconcile-inventory`.
The partial unique index on `unique_key` (queued/running only) makes a
duplicate enqueue a no-op while one is pending, and allows the next scheduled
run after it completes.

### Not built

Multi-warehouse operations, transfers, in-transit stock, routing, suppliers,
purchase orders, procurement, forecasting, external alerting.

---

## 29. Reconciliation scheduling — production runbook

**Status: documented, NOT configured.** There is no production deployment and
no cron entry exists. `vercel.json` is deliberately unchanged — adding a cron
there would schedule calls against an environment where `JOB_RUNNER_TOKEN` is
not set, and every invocation would return 503. Apply the steps below when a
production project exists.

### Endpoint

```
POST https://<your-domain>/api/v1/jobs/run
Authorization: Bearer <JOB_RUNNER_TOKEN>
```

`app/api/v1/jobs/run/route.ts`. It runs one batch (`limit: 25`) of whatever
is due and returns the batch summary. It is a generic tick, not a
reconciliation endpoint — the same call drains reservation expiry and the
purge jobs.

### Authentication

A shared secret, not a session: the caller is infrastructure, not a person.
The token is compared with `timingSafeEqual`, so it cannot be recovered
byte-by-byte through response timing.

- Missing/unset `JOB_RUNNER_TOKEN` on the server → **503**, nothing runs.
- Wrong or absent bearer token → **401**, logged as `jobs.unauthorized_run_attempt`.

### Environment variables

Names exactly as they appear in `core/config/env.ts`:

| Variable | Required | Purpose |
|---|---|---|
| `JOB_RUNNER_TOKEN` | yes | Bearer secret. Minimum 16 characters. |
| `DATABASE_URL` | yes | The queue and the balances both live in Postgres. |
| `DATABASE_URL_UNPOOLED` | migrations only | Direct connection; not needed by the tick. |
| `APP_ENV` | yes | `production` here. |

Generate the token with `openssl rand -hex 32`. Set it in the Vercel project's
environment variables — **never** in `vercel.json`, which is committed.
It must never appear in a log line or a URL query string.

### Vercel Cron

Vercel Cron cannot send an `Authorization` header, so the tick is driven by
a scheduled function that calls the endpoint with the header attached, or by
an external scheduler that can. Either way the cron entry is:

```jsonc
// vercel.json — apply only once JOB_RUNNER_TOKEN exists in the project
{
  "crons": [{ "path": "/api/v1/jobs/tick", "schedule": "0 * * * *" }]
}
```

where `/api/v1/jobs/tick` is a thin authenticated caller reading the token
server-side. **That route does not exist yet** — it is the one piece of code
this setup still needs.

Recurring jobs must also be enqueued. `scripts/run-jobs.ts --seed` does this
locally; in production the same `enqueue` calls belong in the tick, guarded by
their `uniqueKey` so a re-enqueue while one is pending is a no-op.

### Frequency

**Hourly** for the tick. The binding constraint is not reconciliation — it is
`EXPIRE_RESERVATIONS`, which returns abandoned checkout holds to sellable
stock; an hour is already slower than ideal there and anything longer strands
inventory. Reconciliation itself is cheap: one indexed aggregate per balance
row, and at this catalogue size it is milliseconds.

Reconciliation daily would also be defensible, but there is no benefit to
running it less often than the tick that is happening anyway.

### Success and failure

- **Success** → `200` with `{ ok: true, data: { claimed, succeeded, failed, reaped, durationMs } }`.
- **Handler throws** → the job is retried with backoff up to `max_attempts`
  (default **5**), then moves to `dead_letter` with the error in `last_error`.
  It is not retried again and does not block other jobs.
- **Duplicate tick** → safe. Jobs are claimed with a row lock, so two
  overlapping ticks cannot run the same job twice, and the partial unique
  index on `unique_key` (covering `queued` and `running`) stops a duplicate
  being queued while one is pending.
- Reconciliation changes no data under any outcome, so a failed or repeated
  run cannot corrupt stock.

### Verifying it ran

```sql
-- last runs and their summaries
SELECT type, status, completed_at, last_error
FROM background_jobs
WHERE type = 'inventory.reconcile_balances'
ORDER BY created_at DESC
LIMIT 10;
```

`completeJob` stores the handler's **success summary** in `last_error` — the
column doubles as the job's diagnostic field. For a reconciliation run it
reads `{"driftRows":0,"drift":[]}`. Confusing naming; noted as debt.

In the application logs look for `inventory.reconciliation_clean`
(with `rowsChecked`) or `inventory.reconciliation_drift` (with `count` and a
sample), plus `job.succeeded` and `job.batch_complete`.

### When drift is detected

Drift means a balance disagrees with the sum of its ledger — something wrote
stock without a matching movement, or wrote a movement without the balance.

**The job never repairs it.** Overwriting the balance would destroy the only
evidence of what went wrong, and would also hide a second occurrence.

To investigate, without changing anything:

```sql
-- the ledger for one variant, oldest first, with a running balance
SELECT m.created_at, m.reason, m.on_hand_delta, m.reserved_delta, m.note,
       SUM(m.on_hand_delta) OVER (
         PARTITION BY m.variant_id, m.warehouse_id
         ORDER BY m.created_at, m.id
       ) AS ledger_balance
FROM inventory_movements m
WHERE m.variant_id = '<variant-id>'
ORDER BY m.created_at;

-- what the balance claims
SELECT on_hand, reserved, safety_stock, updated_at
FROM inventory
WHERE variant_id = '<variant-id>';
```

The same view is available in the admin UI at
`/admin/inventory/movements?variantId=<id>`, which renders the running
balance per row — the point at which it diverges from `ledger_balance` is the
movement that was missed.

Cross-reference `audit_logs` for the same `resource_id` and the surrounding
window to find which operation and which administrator was involved.

Once the cause is understood, correct it with a **compensating movement**
through the normal adjustment flow (reason `data_entry_error`, with a note
referencing the investigation). Never `UPDATE inventory` by hand: that
reproduces the exact fault reconciliation exists to detect.

---

## 30. Cart and wishlist

Server-backed. The browser holds a cache; the database holds the truth.

### Ownership

Exactly two answers, and the server decides both:

| Caller | Owner |
|---|---|
| Signed in | `userId` from the verified session |
| Guest | SHA-256 of an `httpOnly` cookie token |

`modules/cart/identity.ts` is the only place an owner is derived. Every
service takes an `Owner` produced there, so no request body can nominate whose
cart it operates on — there is no `cartId` or `userId` in any schema, and the
response contains no cart id either.

A signed-in session always wins over a stale guest cookie.

**Guest token.** 32 CSPRNG bytes, base64url. Stored as an unsalted SHA-256
hash (a lookup key for a 256-bit random value, not a password). `httpOnly`,
`SameSite=Lax`, `Secure` outside local, 60 days. Minted on the first WRITE
only — a read must not give a crawler an identity. A malformed cookie is
treated as absent rather than as a lookup.

The cookie is set via `ctx.setHeader` on the route wrapper rather than
`cookies()` from `next/headers`: that helper throws outside a request scope,
which would make every write endpoint impossible to call from a test.

### Merge on sign-in

Hooked into OTP verification. Source is the guest cookie hash on that request;
destination is the user id from the verified exchange. Neither comes from the
body.

- **Cart quantities are SUMMED, then capped at current availability.** A line
  that cannot be carried over at all is REPORTED, never silently dropped;
  reductions are reported too.
- **Wishlist is a UNION** — a product is saved or it is not.
- **Idempotent.** The guest cart is reassigned to the account at status
  `merged` with its token detached, and the guest wishlist is deleted, both in
  the same transaction. A replay finds nothing, so quantities cannot double
  and the token cannot be presented for a second account.
- A merge failure never fails the sign-in.

### Inventory

**A cart does not hold stock.** No cart or wishlist path writes `on_hand` or
`reserved`, creates a reservation, or writes an `inventory_movements` row.
Reservations are taken at checkout by `reservation-service.ts`, which this
module does not call and did not change. Tests assert balances and the ledger
are byte-identical across add/update/remove/clear/merge.

Availability comes from `availableSql` in the inventory module — the same
expression `reserveStock` enforces. A variant with **no** inventory row is
untracked: unknown, and therefore not addable.

A cart that goes stale is re-evaluated on every read. An item that becomes
unavailable is **kept and marked**, excluded from the subtotal, and cannot be
incremented. It is never silently deleted.

### Prices

`cart_items.unit_price_snapshot` is written by the server from the database at
add time. It is never read back as the price to charge: the hydrated cart
always reports the live variant price, and the snapshot exists only to render
"price changed since you added it". No client-supplied price reaches the
database — a test posts `unitPrice` in the body and asserts it is ignored.

### Wishlist shape

Product-level, not variant-level. Saving a dress does not commit to a size.
Moving to the bag auto-selects a single option-less default variant and
otherwise sends the customer to choose — the server will not guess a size.
The saved row is removed only after the cart operation succeeds.

### What the cart page does NOT show

No delivery charge, tax, discount, promotion code or order total — none of
those are decided before checkout. No stock counts dressed as urgency. The
only quantity surfaced is a real limit the server enforced. The checkout
button is a disabled placeholder.

### Removed

The localStorage cart and wishlist. `lib/store.tsx` keeps the same hook
surface but is now a client over the API, so checkout, the header count and
the drawer continue to work against one source of truth. `ProductCard`'s
"Quick add" became "View options": it guessed a colour and size, and a server
cart holds a specific variant.

---

## 31. Cart reliability

### Duplicate-add protection

Adding a variant already in the cart **increments** — correct for two
deliberate taps, wrong for a retry of one tap. A flaky connection, a mobile
browser replaying a POST on resume, or a client retry after a lost response
would all have doubled a quantity.

A cart add now accepts an `operationKey` identifying ONE logical action. The
client mints it at the moment the customer acts and reuses it for every retry
of that action; a genuinely new action gets a new key. Omitting it preserves
the original unconditional behaviour.

**Owner binding.** `idempotency_records` is unique on `(scope, key)` only —
`user_id` takes no part. A client key used verbatim would therefore share a
namespace across shoppers: anyone presenting a key another shopper had used
would lose the insert, pass the fingerprint check with an identical body, and
be handed that shopper's stored `responseBody` — their cart contents, with no
session required. The stored key is now
`sha256(ownerKind:ownerId + ' ' + clientKey)`, so two owners cannot collide,
and neither the raw client key nor the guest token hash is stored in a
correlatable form.

**Transaction boundary.** `withTransactionalIdempotency` writes the record
inside the caller's transaction, so the key and the quantity change commit
together. The pre-existing `withIdempotency` is lease-based — insert lease,
execute, mark complete, in three transactions — which is right for a long
command with external side effects, but leaves a window where a committed
command's "completed" update is lost and a retry re-executes after the lease
ages out. Harmless for an order that is caught elsewhere; a silently doubled
quantity for a cart.

Concurrency is Postgres's: with `ON CONFLICT DO NOTHING`, a second transaction
inserting the same key **blocks** until the first commits or aborts, then
either replays or proceeds. No lease timeout, no polling.

A failed add rolls the record back with it, so a legitimate retry at a
corrected quantity is not refused forever as a fingerprint mismatch.

### Wishlist move-to-cart

Was three transactions — validate, add, remove. If the add committed and the
removal failed, the item sat in both places and a retry added it twice. Now
one transaction, optionally keyed. The rule still holds: the saved item is
removed only after the cart operation succeeds, and every validation failure
throws before the delete.

### Guest retention

**60 days from creation**, recorded in `expires_at` at creation, matching the
`ao_guest_cart` cookie exactly. By the time it passes, the cookie has
certainly expired in the browser, so cleanup can never take a cart a shopper
could still open.

Deleting on inactivity would do exactly that: a cart last touched 31 days ago
is still perfectly reachable by a cookie minted 59 days ago. The recorded
expiry is the honest signal; "not updated recently" is not.

A cart or wishlist owned by a signed-in customer has `expires_at = NULL` and
is never in scope. A merged guest cart is reassigned to the account, so it
falls out of scope too and is kept as history.

`carts.expires_at` existed from the first migration but was **never
written** — every guest cart would have been retained forever. Migration 0009
backfills it, adds the same column to `wishlists`, and adds partial indexes so
the cleanup scan touches only guest rows.

### Cleanup job

`cart.purge_guest_carts`, registered in the existing DB-backed queue and
enqueued by `scripts/run-jobs.ts --seed` under
`uniqueKey: 'recurring:purge-guest-carts'`. Bounded batches (default 200) so
no statement holds locks for long; `cart_items` and `wishlist_items` cascade
from their parents. Repetition and concurrent workers are both safe — a
delete that finds nothing is a no-op. No new infrastructure.

**Production scheduling is still not configured** — see §29.

### Snapshot drift, repaired

Migration 0008 was authored with `--custom`, so drizzle-kit's snapshot was
never updated and still described the pre-Phase-5 schema
(`wishlist_items.variant_id`, `carts.anonymous_token`). `npm run db:generate`
consequently tried to re-derive all of Phase 5 and blocked on rename prompts.
The 0009 snapshot is a faithful capture of the real schema, generated against
an empty migration directory so no rename was ambiguous. `db:generate` now
reports no pending changes.

---

## 32. Checkout and orders

### Shipping and tax are GATED, not guessed

Atlas & Oak has not decided its shipping charges or tax treatment. The
previous `order-service.ts` contained `DEFAULT_TAX_BPS = 800` — an invented
8% applied to every order — and defaulted shipping to zero. Both would have
produced a payable total the business never agreed to.

`modules/orders/checkout-config.ts` reads an explicit policy from the
environment and defaults to **unconfigured**. While unconfigured:

- a quote returns `totals: null` and `checkoutConfigured: false`, naming what
  is missing — never zeros a UI could render as "free";
- placement is refused with **503**, because the gap is the server's, not the
  customer's.

| Variable | Values |
|---|---|
| `CHECKOUT_SHIPPING_MODE` | `free` · `flat` (needs `CHECKOUT_SHIPPING_FLAT_MINOR`) |
| `CHECKOUT_TAX_MODE` | `none` · `inclusive` · `exclusive` (both need `CHECKOUT_TAX_BPS`) |

`none` and `free` are decisions the business states, not defaults we assume.

### The checkout flow

`quoteCheckout` is read-only and holds nothing. `placeOrder` repeats the same
revalidation inside the order transaction, because stock and prices move
between the two.

One transaction, in this order: lock the cart → verify and snapshot the
address → revalidate every line with the rows locked → reserve stock →
price from the configured policy → insert order, items, history → convert
the cart. A crash anywhere leaves no order, no orphaned hold and an intact
cart.

**The client decides nothing.** The request body carries no price, no total,
no cart id and no customer id — there are no such fields. A test tampers with
the stored cart price snapshot and asserts the catalogue price is charged.

`acknowledgedPrices` is the one price-shaped field and it cannot lower a
charge: it records which changed prices the customer has already seen, so
placement is refused when something moved without them seeing it.

### Reservation integration

`reserveStock` already accepted an optional `tx` and runs inside it, so the
hold commits and rolls back with the order. **No reservation code was
changed.** A cart never reserves; only checkout does.

### Order lifecycle

```
pending ──cancel──> cancelled
   └──(verified payment)──> confirmed ──> processing ──> shipped ──> delivered
```

`confirmed` appears in NO administrative transition. An order becomes paid
only through `confirmOrderPayment`, which only a verified payment event may
call. A test iterates the whole transition table asserting `confirmed` is
unreachable from any admin path, and the status endpoint's enum omits every
payment value.

### Snapshots

Order items store product title, variant title, SKU, **variant options** and
unit price; the order stores the delivery address as JSON. Nothing on an
order page joins the catalogue or the address book. Tests rename, reprice and
unpublish a product, then edit and delete the address, and assert the order
is unchanged.

### Expiry

`orders.reservation_expires_at` mirrors the reservation's own expiry.
`orders.expire_unpaid` claims due orders with `FOR UPDATE SKIP LOCKED` in
bounded batches, releases the hold and cancels the order — leaving it
`pending` would show a customer an order that can never ship.
`releaseReservations` only acts on reservations still `held`, so a repeated
batch cannot return the same units twice.

Enqueued by `run-jobs.ts --seed` as `recurring:expire-unpaid-orders`. It must
run at least as often as the 15-minute reservation TTL. **Production
scheduling is still not configured** — see §29.

### Razorpay boundary (NOT integrated)

Payment-specific logic is kept out of order creation. The future phase needs:

1. A payment module creating a Razorpay order from `orders.grand_total`.
2. A column or table for the provider reference — `orders` has `version` and
   room; no payment table was invented in advance.
3. Signature and webhook verification, then exactly one call to
   `confirmOrderPayment(orderId)`, which commits the reservation and moves the
   order to `confirmed`/`paid` idempotently (already safe to call twice).
4. Failure handling: leave the order `pending` and let the expiry sweep
   release the hold, or call `cancelOrder`.

No SDK, no dependency, no key, no fake reference, no simulated success.

### Resend boundary (NOT integrated)

`orders.email` is now nullable — phone is the authentication factor and most
customers have no email. The future phase hooks these points: order placed
(after `placeOrder` commits), payment succeeded/failed (inside the payment
module), order cancelled (`cancelOrder`, `expireUnpaidOrders`), shipped and
delivered (`advanceOrderStatus`). Checkout must never depend on delivery.

No SDK, no send, no fake delivery record.
