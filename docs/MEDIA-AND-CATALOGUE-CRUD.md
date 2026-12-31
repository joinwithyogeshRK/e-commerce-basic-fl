# Catalogue media on Neon, and full product CRUD

Plan of record. Written 31 December 2026, after establishing by test what Neon
Object Storage can and cannot do.

## What was wrong before this

Two things, one of them my error.

**I said Neon had no object storage.** It does. The credentials were already in
the project's environment (`AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`) and I asserted otherwise twice without checking. On
that false premise I provisioned a Vercel Blob store. It works, but it is a
second vendor the project did not need.

**Product images could not be managed properly.** Images lived as files
committed to `public/catalog` — 129 files, 28 MB — and the 80 rows in
`product_images` all pointed at paths under `/catalog/`. An operator could not
add one because there was nothing to add it to, and a product could not be
deleted or restored from the admin at all.

## What the research established

Tested directly against the live endpoint, not read from documentation alone:

| Question | Answer |
|---|---|
| Does Neon have S3-compatible object storage? | Yes — `<branch>.storage.c-9.us-east-2.aws.neon.tech` |
| Can objects be read anonymously? | **Yes**, from a `public_read` bucket. 200 + correct content type |
| Can an existing private bucket be opened up? | No. `PutBucketAcl` and `PutBucketPolicy` both answer `NotImplemented` — access level is fixed at creation |
| Does `Cache-Control` survive an upload? | Yes, returned verbatim on read |
| Is there a CDN? | **No.** Every read is served from the bucket's region |
| Latency, 400 KB image, this machine | Neon ~3.2 s · Vercel CDN ~1.1 s |
| Free allowance | 5 GB per project. The whole catalogue is 28 MB |
| Branch behaviour | Copy-on-write per branch. A branch reset restores storage to the parent's state |

## Decisions

**Images live in Neon Object Storage, in one `public_read` bucket named
`catalog`.** This is what was asked for, and the research says it works.

**They are served through a route on our own domain, not from Neon directly.**
Neon has no CDN and is three times slower from here, which is a real cost on a
page showing twelve product cards. A thin proxy on Vercel puts the CDN back in
front while the bytes still live in Neon. The keys are UUIDs and therefore
immutable, so `max-age=31536000, immutable` is honest and the cache hit rate
will be near total.

**One bucket, keyed by product id — not one bucket per category.** The three
buckets already created (`acessories`, `clothes`, `shoes`) are left alone and
untouched; they are empty and cost nothing. They are not used because a
product's category changes and its photographs would then have to move
buckets, and because a product in two categories has no single home. The key
`products/<product-id>/<uuid>.<ext>` survives any amount of recategorising.

**Vercel Blob is removed.** It was provisioned on a false premise. Leaving two
storage backends wired up means every future reader has to work out which one
is real.

## Phases

Each phase ends with its tests passing before the next begins.

### Phase 1 — A Neon storage driver
`core/storage/image-store.ts` grows a `neon` driver beside the existing `blob`
and `disk` ones, selected when the S3 credentials are present. Uploads set
`Cache-Control` and the content type at write time.

*Tests:* driver selection order; key generation; refusal of oversized and
non-image files; that a failure to delete never throws.

### Phase 2 — Serving the bytes
`/api/v1/media/[...key]` streams an object from the bucket and returns it with
immutable cache headers. Keys are validated; traversal is impossible.

*Tests:* a stored object round-trips; an unknown key 404s; traversal attempts
are refused; the cache header is present.

### Phase 3 — Moving the existing catalogue in
A script uploads every distinct referenced image to Neon and rewrites
`product_images.url` to the new path, inside one transaction. Idempotent: a
second run is a no-op. The files stay in `public/` — deleting them is a
separate decision and nothing is gained by coupling it to this.

*Tests:* every row is rewritten; every new URL resolves; a second run changes
nothing; the storefront renders the same images.

### Phase 4 — Full product CRUD
Create, read, update, delete and restore a product from the admin, with its
images, colours, sizes and prices. Delete is a soft archive — a product with
orders cannot be erased without erasing the order history that references it.

*Tests:* each operation end to end; archiving hides a product from the
storefront but keeps its past orders readable; restoring brings it back.

### Phase 5 — Live
Deploy, verify against production, and confirm every image on the storefront
resolves from Neon.
