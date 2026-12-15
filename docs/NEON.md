# Neon setup

**Project:** `autumn-fire-41561193` (org `org-bold-fog-50836012`), branch `production`
**Live:** https://atlas-and-oak.vercel.app
**Date:** 15 December 2026

---

## 1. What is wired, and what is not

Five services were enabled in the Neon console. Only two have a consumer in
this app today. The rest are declared in `neon.ts` and left unused rather than
given invented work:

| Service | Status | Why |
|---|---|---|
| **Postgres** | **Wired and serving** | The app's only datastore. 44 tables, 12 migrations, seeded. |
| **Object Storage** | Provisioned, not yet wired | Three buckets exist. Product imagery still ships from `public/`. Genuine next step — see §5. |
| Functions | Declared, unused | The app runs on Vercel and owns its own API routes. One real fit exists — see §5. |
| AI Gateway | Declared, unused | The storefront has no AI feature. The "assistant" that used to sit on it was a canned responder with no model behind it, and was deleted. It also has **no credits**, so no models are reachable. |
| Realtime | Declared, unused | Nothing on the storefront live-updates. |

Wiring the last three would mean inventing features to justify them. They are
one config change away whenever a real use appears.

---

## 2. Agent skills and MCP

Checked before changing anything:

- **Agent skills** — all seven (`neon`, `neon-postgres`, `neon-auth`,
  `neon-functions`, `neon-object-storage`, `neon-realtime`,
  `neon-ai-gateway`) were already installed at user level and reported
  *up to date*. **Nothing installed, nothing changed.**
- **MCP server** — `plugin:neon:neon` was already configured. Left alone: the
  skill's own guidance is *"prefer the CLI over the MCP server unless the user
  instructs otherwise"*, and the CLI is authenticated and working.

---

## 3. Database

**Driver: `node-postgres`, not the Neon serverless driver.** The skill is
explicit — *"On Vercel, use `node-postgres` (`npm install pg`)"*. `DB_DRIVER`
on Vercel had been set to `neon` earlier in the session; that is **corrected
to `node`**. The serverless driver is for edge runtimes; these API routes
declare `runtime = 'nodejs'`.

**Pooled vs direct, as the skill requires:**

| | Used for |
|---|---|
| `DATABASE_URL` (`-pooler`) | application traffic |
| `DATABASE_URL_UNPOOLED` | migrations, seeds, verification |

### What was run

```
npm run db:migrate        12 migrations, 180s
npm run db:seed           24 permissions, 5 roles, 59 grants, 1 admin
npm run db:seed:catalog   10 products (9 published), 87 variants
npx tsx scripts/seed-stock.ts 25   82/82 variants stocked
```

Verified by querying columns, not just the migration ledger — the handoff doc
records a case where 12 migrations were recorded as applied while two of them
had been truncated to comments. `orders` carries all three expected columns.

**Two retries were needed on the first seed.** Neon's free-tier compute
suspends when idle and drops the connection mid-script on a cold start; both
seeds succeeded once the compute was warm. Not a code fault, but worth knowing
before assuming a seed failure is real.

### Opening stock

`scripts/seed-stock.ts` is new. `seed-catalog.ts` deliberately leaves
inventory empty — "no record" and "zero on hand" are different claims — so
stock arrives through `receiveStock`, one receipt per variant, which keeps the
balance and the immutable movement ledger in agreement. 82 receipts, 82 ledger
rows, no drift.

It is development data against a catalogue the seed itself labels
`FABRICATED DEVELOPMENT DATA`. Do not run it against real trading stock.

---

## 4. The SMS guard that blocked the deploy

The first production build failed:

```
Error: Mock SMS delivery cannot be used when APP_ENV=production.
```

`core/config/env.ts` threw at module load if SMS was in mock mode. That took
the **whole deployment** down over one capability: a catalogue nobody needs to
sign in to browse could not be published at all until Fast2SMS credentials
existed.

The check now warns at startup and refuses at send time instead. **No
protection was lost** — `MockSmsProvider.send` already returns a hard failure
when `isProduction`, so a code is never logged and never reported as
delivered. `tests/unit/sms-mock-production-refusal.test.ts` proves it.

**Consequence: sign-in does not work on the live site.**

The sentence that used to sit here — "it fails with a clear error" — was
**wrong**, and the engineering session caught it. Verified against live on
15 Dec:

```
POST /api/v1/auth/otp/request  ->  200
{"ok":true,"data":{"phoneMasked":"+9198*****099",
                   "expiresInSeconds":300,
                   "resendAvailableInSeconds":60}}
```

The customer is told a code is on its way and that it expires in five
minutes. No code was sent and none ever will be.

`modules/identity/otp-service.ts` records the failure thoroughly — it writes
`deliveryStatus: 'failed'`, `deliveryFailedAt`, `deliveryFailureReason`, an
`otp_send_failed` auth event, and a log line — and then returns the success
shape regardless, because the `return` block has no branch on
`delivery.status`. The failure is perfectly observable from the inside and
invisible from the outside.

That is a silent false statement to a customer, and it breaks the standing
constraint against claiming something happened that did not. It is queued as
item 7 in `docs/HANDOFF-DEV-2026-12-15.md`.

Browsing, cart and checkout-quote all work. `devCode` is correctly absent
from the response, which confirms `APP_ENV=production` is set.

---

## 5. Worth doing next

1. **Move product imagery into Object Storage.** It currently ships inside the
   deployment bundle from `public/catalog/`. The buckets exist. This is the
   clearest real use for a service already paid for.
2. **The job runner has no cron.** `orders.expire_unpaid` must run at least as
   often as the 15-minute reservation TTL or stock stays held on dead orders —
   flagged in `docs/REVIEW-2026-12-14.md` and still open. A Neon Function on a
   schedule is a genuine fit, and would be the first honest use of Functions
   here.
3. **Bucket name typo.** `acessories` is missing a `c`. `neon.ts` matches the
   console rather than silently creating a fourth bucket. Buckets cannot be
   renamed in place; recreate it as `accessories` before anything writes to it.
4. **AI Gateway has no credits**, so no models are reachable even if something
   called it.

---

## 6. Environment

Set on Vercel (production and preview):

```
DATABASE_URL            pooled Neon
DATABASE_URL_UNPOOLED   direct Neon
DB_DRIVER=node          corrected from 'neon' per Neon's Vercel guidance
APP_ENV=production      closes the OTP-in-response bypass (REVIEW §P0-5)
AUTH_SECRET             generated, never printed
JOB_RUNNER_TOKEN        generated, never printed
APP_BASE_URL            https://atlas-and-oak.vercel.app
SMS_PROVIDER=mock       sign-in refuses at send; see §4
```

`.env.local` holds the same values locally plus the Object Storage, Realtime
and AI Gateway variables `neon deploy` pulled in. It is gitignored; the
pre-Neon copy is at `.env.local.pre-neon.bak`.

`.env.test` was **not** touched — the suite (644 tests at time of writing) runs against local
Docker Postgres, not Neon.
