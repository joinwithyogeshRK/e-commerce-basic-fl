# Developer handoff — ATLASCO

**For:** the engineering session
**From:** the reviewing session
**Date:** 15 December 2026

---

## Your role

You are the **developer**. You own the code: you write it, you commit it, you
push it.

A separate reviewing session tests the running application, reads your diff
and reports findings. It does not write code. You do not review your own work
and call it reviewed — that is what the other seat is for.

Two things follow from that:

1. **Write commit messages for a reader who was not here.** The project's
   context lives in git and `docs/`, not in a chat window. A session can be
   lost at any moment; nothing important should only exist in one.
2. **When you finish a piece, say what you changed and what you did not
   verify.** The reviewer will check. Guessing on your behalf wastes a pass.

---

## Orient yourself first — do not trust this document

Everything below was true when it was written. Verify before acting on it.
The previous handoff in this project (`docs/PROJECT-STATE.md`) was detailed,
confident and wrong in several places: it said no shipment entity existed
(there is one, with `carrier` and `tracking_number`), and that the demo
checkout ended on a success screen (it ended on a 404).

### 1. The repo

```
~/e-commerce-basic-fl
branch: feat/atlasco-redesign     ← NOT main. main is the old storefront.
head:   f41947e
```

Working tree is clean and everything is pushed. Start by reading, in order:

- `docs/REVIEW-2026-12-14.md` — the full test report against the old build
- `docs/REBUILD-2026-12-15.md` — what the storefront rebuild changed
- `docs/NEON.md` — database, deployment, what is wired and what is not
- `docs/ARCHITECTURE.md` — the long-form design record

### 2. The running app

Local:

```
docker compose -f docker-compose.dev.yml up -d   # Postgres on 55432
npm run dev                                      # localhost:3000
```

Note `.env.local` now points `DATABASE_URL` at **Neon**, not local Docker.
The pre-Neon copy is at `.env.local.pre-neon.bak` if you want local-only.
`.env.test` is untouched and still uses Docker — the suite does not hit Neon.

Live: **https://atlas-and-oak.vercel.app**

### 3. Walk it with Playwright before you change anything

Do not read your way to an opinion. Open the app and use it:

- Home, `/shop`, a product page, add to bag, `/cart`, `/checkout`
- `/admin` — sign-in is phone OTP; in local dev the code is printed to the
  server log and shown on screen
- 390px viewport as well as desktop

Compare against the reference the design follows:
**https://xtremexmartialarts.com/**

Design tokens were measured, not guessed — they are recorded in
`docs/REBUILD-2026-12-15.md` §2 and §2b. If you change a button, a card or a
heading, match the measured values or say why you departed.

---

## Standing constraints

These have governed the project throughout and are not negotiable. Most of
the findings in the review are cases where an earlier build broke one.

- Never commit secrets. `.env*` is gitignored — keep it that way.
- Never use floating point for money. Minor units everywhere; `core/money.ts`
  owns the conversions.
- Never trust a client-supplied price, role, customer id or cart id.
- Never simulate a successful payment, or mark an order paid without verified
  evidence.
- **Do not invent shipping charges, tax rates, delivery estimates, discounts,
  stock counts or prices.** If the business has not decided it, the UI says so
  or renders nothing. `lib/site.ts` holds the feature flags that enforce this.
- Do not weaken or delete a test to get a pass.
- Do not claim a check ran unless it ran.
- Do not claim production readiness because tests pass.

---

## Work queue

Six items. All are specified, none need a business decision. Do them in this
order; each is independently shippable.

### 0. The cart adds different currencies together — DO THIS FIRST

**Severity: critical. Money correctness.** Found by the engineering session,
not by the review — the review recorded the symptom as P1-5 ("empty cart says
INR, populated says USD") and did not find the cause. This is the cause.

Reproduced on the live site:

```
add $165.00 Vale Merino Crew (USD)   -> currency USD, subtotal 165.00
add  ₹220.00 Drift Cashmere Scarf (INR) -> currency INR, subtotal 385.00
```

`165 + 220 = 385`, labelled INR. That figure flows into `computeTotals`, the
checkout quote, and the `orders` row — it is a payable amount.

The catalogue is **not** uniformly USD as three documents claim: 86 USD
variants and 1 INR (`DRIFT-CASHMERE-SCARF`). Worse, that product's own row
says `currency = 'USD'` while its variant says `'INR'`, so the data is
internally inconsistent too.

**The seed data exposes it; the hole is in the server.** Do not fix this by
correcting the seed — that hides it. There is no currency comparison anywhere
in `modules/cart` or `modules/orders`:

- `modules/cart/repository.ts:204` — `lines[0]?.currency ?? cart?.currency ?? 'INR'`
  labels the whole cart from whichever line happens to sort first. The label
  is therefore non-deterministic.
- `modules/orders/checkout-service.ts:350` — same pattern.
- Both subtotals `reduce` over `Number(l.lineTotal)` regardless of currency.

**Three more sites found in a follow-up audit for this pattern. They were not
in the first version of this item.**

- **`modules/orders/order-service.ts:191` — `currency: lines[0].currency` is
  the order INSERT.** This is the worst of them: a mixed cart does not merely
  display a wrong number, it **writes an `orders` row** whose `grand_total`
  was summed across currencies and whose `currency` was picked from whichever
  line sorted first. The bug reaches durable storage and a payable amount.
- **`products.currency` is never recomputed from its variants.**
  `recomputeProductPricing` (`modules/catalog/pricing.ts:17`) refreshes
  `min_price`, `max_price` and `on_sale` on every variant write — but not
  `currency`, despite `schema.ts:154` describing the group as "denormalised
  from active variants; recomputed on variant write". So the field drifts and
  nothing corrects it.

  Confirmed live: `/api/v1/catalog/products` reports
  `drift-cashmere-scarf` as **`220.00 USD`** when its only variant is
  `220.00 INR`. Customers are shown a dollar sign on a rupee price, on the
  listing, right now.
- `modules/catalog/page-data.ts:80` and `:104` — listing-level
  `items[0]?.currency`, same shape, lowest impact of the three.

What to build:

1. **Refuse the add.** `addToCart` rejects a variant whose currency differs
   from the cart's established currency. Use the existing error taxonomy —
   this is a `VALIDATION_FAILED`/`CONFLICT`, with a message a customer can
   act on.
2. **Refuse to price, and refuse to persist.** `getCartView`, the checkout
   quote **and `placeOrder`** must not accept a mixed cart. If one exists, that is a data fault: surface it as an issue on
   the cart, do not silently pick `lines[0]`. A number nobody can honour is
   worse than an error.
3. **Stop it at the source.** Two parts:
   - A variant's currency must equal its product's currency on write.
     Service-level validation is enough for now; a CHECK constraint is better
     but needs a migration — your call, say which you did.
   - Add `currency` to `recomputeProductPricing` so the denormalised field
     cannot drift from the variants it claims to be derived from. Without
     this, the listing keeps mislabelling prices even after the cart is
     guarded.
4. **Then** fix the seed so the dev catalogue is single-currency.

Tests must cover: mixed add rejected, a mixed cart refuses to quote, and
variant/product currency agreement on write. Each must fail without the fix.

Worth raising, not required: `Minor` is a branded integer with no currency in
the type. A `Money = { amount: Minor; currency: Currency }` would make this a
compile error instead of a runtime one. That is a real refactor — flag it,
do not start it.

### 1. Idempotent checkout replay returns HTTP 500

**Severity: high.** A customer who double-taps "Place order" is told the
purchase failed when it succeeded, and will try again.

- There are **three** `responseBody as T` sites. `:95` and `:126` are inside
  `withIdempotency` — the lease-based path, which **checkout does not use**.
  Checkout goes through `withTransactionalIdempotency` (from line 215), and
  its replay return is **`:258`**. Fixing 95/126 alone leaves this bug intact.
  All three are the same JSONB round-trip, so `Date` comes back a **string**;
  the `as T` cast hides it from `tsc`. Fix all three, but :258 is the one that
  reproduces the reported failure.
- `app/api/v1/checkout/place/route.ts:60` then calls `.toISOString()` on a
  string and throws.

Reproduce: two identical `POST /api/v1/checkout/place` with the same
`Idempotency-Key` and `operationKey`. First returns 201, second returns 500
with `order.reservationExpiresAt.toISOString is not a function`.

Fix at the boundary — either the service returns an ISO string, or the route
coerces. Then **add a route-level replay test**: `grep -rln "checkout/place"
tests/` returns nothing today, which is why 617 passing tests never saw this.
The existing replay assertions call the service, not the route.

### 2. Type-ahead only matches the first word of a title

`modules/catalog/search-service.ts:144` uses `ilike 'term%'`, anchored to the
start of the whole title. Confirmed live:

```
suggest?q=watch  -> 0 results      search?q=watch  -> 1
suggest?q=shirt  -> 0 results      search?q=shirt  -> 1
suggest?q=oak    -> 1 result       (leading word, so it works)
```

`%term%` fixes it. Consider matching on word boundaries or reusing the FTS
index instead — `oak` should probably still rank above `oakley`.

### 3. `APP_ENV` defaults to `local`

`core/config/env.ts:17`. Every production guard keys off this value, and
nothing cross-checks `NODE_ENV` or `VERCEL_ENV`.

The leak is wider than "a deploy that forgets it".
`modules/identity/otp-service.ts:189` reads
`env.APP_ENV === 'production' ? undefined : code` — so **`staging` leaks the
OTP too**, deliberately set, not just omitted. Any value other than exactly
`production` returns the code in the HTTP response. That is a complete
authentication bypass, and it fails **open**.

It is set correctly on Vercel now, so this is latent rather than live. Fix the
default: make it required, or derive it and fail startup on mismatch. Add an
assertion that `devCode` is never populated when `NODE_ENV === 'production'`,
so the bypass needs two independent mistakes. One test.

### 4. Product imagery ships inside the deployment bundle

`public/catalog` (3.3M) and `public/brand` (3.0M) are in the repo and the
build output. Three Neon Object Storage buckets are provisioned and unused —
`clothes`, `acessories`, `shoes`.

Move the images, serve them from storage, update `product_images.url`. Read
the `neon-object-storage` agent skill first. Note `acessories` is missing a
`c`; buckets cannot be renamed in place, so recreate it before anything
writes to it.

### 5. No cron for the job runner

`orders.expire_unpaid` must run at least as often as the 15-minute
reservation TTL, or stock stays held on orders nobody paid for. Nothing runs
it today.

`POST /api/v1/jobs/run` exists and is authenticated by `JOB_RUNNER_TOKEN`
(already set on Vercel). Either a Vercel Cron hitting that route, or a Neon
Function on a schedule — the latter is the one genuine use for Functions in
this project. Read the `neon-functions` skill before choosing.

### 6. Cold Neon compute can 500 the homepage

**Observed twice, mechanism clear, repro unconfirmed** — reported honestly by
the engineering session, which could not reproduce it after a 90s idle.

`core/db/client.ts:58` sets `connectionTimeoutMillis: 5_000` with no retry. A
suspended free-tier Neon compute takes longer than that to wake, so the first
request after a long idle fails with `Connection terminated due to connection
timeout` out of `listProducts -> loadShopData -> HomePage`. Retries succeed.

**Reproduced 15 Dec during the item 0 review, and it is broader than first
reported.** It is not the homepage specifically — the failing query was the
**session resolver** (`sessions` join `users` join `roles`), which every
request runs. `durationMs=5006` matches `connectionTimeoutMillis` exactly.
Any route can 500 on a cold compute, not just `/`.

A bounded retry on connection acquisition is the fix; raising the timeout
alone just moves the cliff.

**It also degrades to a lie, and that half is mine.** When `/api/v1/cart`
500s, `components/cart/CartProvider.tsx:84-93` swallows the error and sets
`loading = false` regardless. Its comment says *"an empty bag is a much worse
lie than a stale one"* — right intent, but it only protects the **stale**
case. On a **first** load there is no previous cart, so state stays `EMPTY`
and `app/cart/page.tsx:25` renders **"YOUR BAG IS EMPTY"** to a customer
whose bag has items in it. Observed exactly that during review.

So item 6 is two fixes, and they belong together:

1. Bounded retry on connection acquisition in `core/db/client.ts`.
2. `CartProvider` must distinguish *never loaded* from *loaded and empty*.
   A failed first load is an error state with a retry, not an empty bag.
   The second one is independently worth doing — any transient 500 produces
   the same false empty bag, cold compute or not.

### 7. A failed SMS send reports success to the customer

**Found by the engineering session on 15 Dec. Severity: high — it is a silent
false statement, not a missing feature.**

`POST /api/v1/auth/otp/request` returns `200 {"ok":true, expiresInSeconds:
300, resendAvailableInSeconds: 60}` even when delivery failed. Verified
against live. A customer is told a code is coming and that it expires in five
minutes; none was sent.

`modules/identity/otp-service.ts` already knows. It writes
`deliveryStatus: 'failed'`, `deliveryFailedAt`, `deliveryFailureReason`, an
`otp_send_failed` auth event and a log line — then falls through to a `return`
block with no branch on `delivery.status`.

This is the mock provider's refusal today, but it is not a mock-only problem:
a real Fast2SMS outage would behave identically. Fixing the credentials does
**not** fix this.

What to build: when delivery fails, say so. A `DEPENDENCY_UNAVAILABLE` naming
the problem — "We could not send a code right now. Please try again shortly."
— is honest and actionable.

One thing to think about rather than assume: there is a real argument for not
telling a caller whether an SMS reached a specific number, because it leaks
whether that number exists. That argument does not cover this case — the
failure here is total and systemic, not per-number — but if you distinguish
the two, say which you did and why.

Do not paper over it by removing `expiresInSeconds` from the response. The
problem is the claim, not the field.

---

## Not in your queue

**Do not start these.** They are blocked on the business, and building against
a guess means rebuilding:

- What ATLASCO actually sells. The catalogue is premium fashion — watches,
  cashmere scarves, slip dresses — while the design and imagery are
  performance apparel. The live site shows a gym photograph captioned
  "Harbour Automatic Watch". This is the most visible problem on the site and
  **no front-end change fixes it.**
- Shipping and tax policy. Checkout correctly refuses to price an order until
  these are configured. Do not substitute a default to make it work.
- Real INR prices. The catalogue is fabricated USD.
- Fast2SMS credentials. Sign-in fails at send time with a clear error until
  they exist; browsing is unaffected. This is deliberate — see `docs/NEON.md`
  §4 for why the startup guard was moved.
- CSRF. Real, and in the review, but it needs a decision about the threat
  model alongside pinning the trusted proxy header. Raise it; do not
  freelance it.

---

## Definition of done, per item

1. The behaviour is fixed, demonstrated against the running app.
2. A test covers it, and that test fails without your fix.
3. `npx tsc --noEmit`, `npm run lint`, `npx vitest run`, `npm run build` all pass.
4. Committed with a message explaining *why*, not just what.
5. You state what you did **not** verify.

On (3): the suite is intermittently red on two job-queue tests
(`cart-reliability`, `inventory-history-and-reconciliation`). They assert on a
single batch's counter while the runner uses `FOR UPDATE SKIP LOCKED`, so a
legitimate skip reads as a failure. Both pass in isolation. If you see those
two fail, re-run before assuming you broke something — and if you have spare
capacity, draining to terminal instead of sampling one batch would fix it
properly.
