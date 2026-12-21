# ATLASCO — the pages behind the homepage

**Design & build plan · 21 December 2026 · nothing in here is built yet**

An audit of every interior page against `xtremexmartialarts.com`, what the
measurements actually say, and a sequenced plan. Captured page by page with
Playwright at a 1440px viewport and measured rather than eyeballed.

---

## 1. What I found

Three separate problems turned up. They need different fixes, and conflating
them is why "make the pages better" has no single answer.

### Problem one — five pages don't exist

These are not badly styled. They render a `RouteSkeleton` placeholder: a title
and a "depends on" note. No styling work will help them.

| Page | State | What's actually there |
|---|---|---|
| `/account/profile` | **stub** | Placeholder. No name, no phone editing, nothing. |
| `/account/settings` | **stub** | Placeholder. |
| `/account/returns` | **stub** | Placeholder — though the returns engine exists in the backend. |
| `/account/reviews` | **stub** | Placeholder. The reviews table has 0 rows. |
| `/account/wishlist` | **stub** | Placeholder — but `/wishlist` (157 lines) is real. Two routes, one empty. |

### Problem two — the interior pages never adopted our own design system

This is the surprising one. The tokens already exist in `tailwind.config.ts`:
`shadow-card`, `shadow-lift`, `shadow-pop`, a `silk` easing curve, and
`fade-up` / `slide-in-right` keyframes. The homepage uses them. The interior
pages don't.

| Page | Height | Distinct radii | Shadows | Verdict |
|---|---:|---:|---:|---|
| Home | 7,238px | 3 | 1 | good — you agree |
| Shop | 3,754px | 2 | 1 | decent |
| Product | 2,549px | 2 | 2 | **thin** — theirs is 5,824px |
| Cart | 1,712px | **0** | 1 | **flat** |
| Checkout | 1,893px | **0** | 1 | **flat**, large dead zone |
| Account hub | 1,365px | 1 | 1 | **bare** — phone number as the H1 |
| Order list | 1,486px | 2 | 1 | thin |
| Order detail | 1,652px | 3 | 1 | thin |

> **Zero border-radii on cart and checkout.** Every panel is a hard-edged
> rectangle with a 1px border and no depth. The reference uses 8px, 30px and
> 50px radii with layered shadows (`0 12px 34px rgba(0,0,0,.5)`). That single
> difference accounts for most of "they just look like nothing".
>
> The ground colour and type are already right — both sites are `#0b0b0b` with
> a condensed display face. We are not far off. The interior pages are just
> undressed.

### Problem three — coupons cannot be created at all

`/admin/promotions` only *reads* coupons. There is no coupon write API anywhere
in `app/api`. The only way a coupon exists today is the `add-demo-coupons.ts`
seed script. This is new functionality, not restyling.

---

## 2. How they do motion — and what I would do instead

The reference runs **GSAP + ScrollTrigger** and **Swiper**, with 160
reveal-targeted elements, `will-change` on 20, and `backdrop-filter` on 4 —
that last one is the "morphism" effect.

> **I would not add GSAP.** We already do scroll reveals with native
> `animation-timeline: view()` — no library, no scroll listener, nothing on the
> critical path, and it went Baseline across all four browser engines in
> October 2026. It handles everything described: entrances from left and right,
> stagger, fades.
>
> GSAP earns its weight for *scrubbed* and *pinned* timelines — effects tied
> frame-by-frame to scroll position. We do not have one of those planned. If we
> later want a pinned product sequence I will revisit it and say so.

### The motion vocabulary to build

| Name | Effect | Used on |
|---|---|---|
| `.reveal` | rise 28px + fade — **already exists** | live on the homepage |
| `.reveal-left` | enters from −40px X | order rows, cart lines, admin table rows |
| `.reveal-right` | enters from +40px X | summary panels, facing half of split sections |
| `.reveal-scale` | settles from 0.96 | account tiles, stat cards, coupon chips |
| `.glass` | `backdrop-filter: blur(14px)` + 1px inner highlight | sticky summary, cart drawer, promo bar, modals |
| `.lift` | hover: −2px + `shadow-lift` | every card and row that is clickable |

Directional reveals alternate down a page — left, right, left — so a list reads
as dealt rather than dropped. All of it sits behind `@supports` and
`prefers-reduced-motion`, exactly as the current reveal does, so an unsupported
browser shows a normal page rather than a blank one.

### Tokens to add

```ts
borderRadius: { card: '14px', panel: '18px', pill: '100px' }
boxShadow:    { glass: 'inset 0 1px 0 rgba(255,255,255,.06), 0 18px 60px -24px #000' }
backdropBlur: { glass: '14px' }
```

Shadows and easing already exist. **Radii are the genuine gap** — there are no
radius tokens at all today, which is why interior panels default to square.

---

## 3. The plan, in order

Sequenced so each phase ships something visible. Estimates are rough and assume
the existing test suite stays green.

### Phase 1 · Design system — *foundation, small*

- Add the radius, glass and blur tokens above
- Add `.reveal-left`, `.reveal-right`, `.reveal-scale`, `.glass`, `.lift` to
  `globals.css`, guarded like the existing reveal
- Promote `.card` and `.field` to the new radii and shadows so everything
  downstream inherits them

Nothing visible ships here, but every later phase gets shorter.

### Phase 2 · Cart & checkout — *the money path, large*

- **Cart:** rounded line cards with hover lift, quantity steppers, per-line
  savings, a sticky glass summary, "you might also like" under the lines
- **Checkout:** fill the dead zone with a 3-step progress rail
  (Address → Payment → Confirm), a delivery estimate, and trust marks under the
  pay button
- **Coupon field** promoted from a plain input to an applied-chip with a
  removable ✕, matching the reference
- **Place-order:** a real confirmation screen — order number, timeline, what
  happens next — instead of landing on the order page cold
- Summary panel enters from the right; line items from the left, staggered

### Phase 3 · The account area — *five stubs to build, large*

- **Account hub:** replace the raw phone-number H1 with a proper header —
  initials avatar, member-since, order count — and a full tile grid
- **Profile** and **Settings**: build for real (name, phone, email, locale,
  notification preferences)
- **Returns:** wire the existing returns engine to a UI
- **Reviews:** "review your purchases" from delivered orders
- **Wishlist:** delete the stub route, point it at the real `/wishlist`
- **Order list:** status pills, thumbnails, reorder button, filters
- **Order detail:** a vertical tracking timeline, not a flat list

### Phase 4 · Coupons, end to end — *new functionality, medium*

- **Coupon CRUD API** — `/api/v1/admin/coupons`, gated on `PROMOTION_WRITE`,
  audited the same way the tax settings now are
- **Admin form:** create, edit, deactivate — type, value, min spend, cap,
  window, usage limits
- **Product-page dropdown:** "Offers available" expanding to applicable coupons
  with copy-to-clipboard
- Tests covering the refusal paths, matching the existing coupon-service suite

### Phase 5 · Admin screens — *operations, medium*

- **Inventory:** stock levels with low-stock highlighting, inline adjustment,
  movement history
- **Orders:** filterable table, status transitions, fulfilment actions, payment
  state at a glance
- Shared admin shell: data tables, stat tiles, filter bars — built once, used by
  both

### Phase 6 · Product page depth — *optional, medium*

- Ours is 2,549px to their 5,824px — less than half the page
- What they have that we don't: size guide, fit recommender,
  delivery-by-pincode, reviews with photos, "bestselling combo", editorial
  blocks
- Worth doing, but the one phase that is genuinely additive rather than
  corrective. Happy to defer.

---

## 4. Two things I would push back on

**Don't copy their checkout.** Theirs is Shopify's hosted checkout wrapped by
GoKwik — we cannot replicate it and should not try. Ours keeps the customer on
our own domain, which is better. I will match the *visual language*, not the
flow.

**Reviews will look empty.** Their product pages lean hard on social proof —
307 reviews, star ratings, live "someone just bought this" toasts. Our reviews
table has **zero rows**. I can build the UI, but it will render blank until
there are real reviews, and I will not invent any. Worth deciding whether the
product page should carry review furniture at all before there is anything in
it.

---

## Method

Measured 21 December 2026 with Playwright against `atlas-and-oak.vercel.app` and
`xtremexmartialarts.com`. Page heights are full-document at a 1440px viewport.
Radius and shadow counts are distinct computed values across the first 900
elements of each page. Reference motion stack read from loaded scripts and
computed styles.

Also published as an artifact:
https://claude.ai/code/artifact/3c1d97c5-b520-489d-ae18-c5960934b059
