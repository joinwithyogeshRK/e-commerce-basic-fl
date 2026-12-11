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
| Rate limiting | on | on | on | on |
| `AUTH_SECRET` | dev value | test value | required | required |

`core/config/env.ts` validates at startup and **refuses to boot** staging or
production without `DATABASE_URL` and `AUTH_SECRET`.

**Driver note:** `drizzle-orm/neon-http` is deliberately unused. It sends one
HTTP request per statement and cannot run a multi-statement transaction, which
would make `BEGIN … SELECT FOR UPDATE … COMMIT` impossible — exactly what
inventory and order creation require. The WebSocket `Pool` is the production
driver. Migrations always use a direct, unpooled connection.
