import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

/**
 * Neon Object Storage, which is S3-compatible.
 *
 * ── Why this and not Vercel Blob ───────────────────────────────────────────
 * Because the project already had it. The credentials sit in the same
 * environment as `DATABASE_URL` and always did; a Blob store was provisioned
 * on my mistaken assertion that Neon had no object storage. One vendor fewer
 * is worth the swap on its own, and the bytes now live beside the database
 * that references them.
 *
 * ── What was verified against the live endpoint ────────────────────────────
 * A `public_read` bucket serves anonymous GETs with the right content type,
 * and returns whatever `Cache-Control` was set at upload. An access level is
 * fixed when the bucket is made: `PutBucketAcl` and `PutBucketPolicy` both
 * answer `NotImplemented`, so a private bucket can never be opened up and the
 * bucket this writes to must have been created `public_read`.
 *
 * ── Why the client is built lazily ─────────────────────────────────────────
 * This module is imported by code that runs during the build, where the
 * credentials may be absent. Constructing an S3 client at module scope would
 * make an unconfigured deployment fail to build rather than fail to upload.
 */

export const BUCKET = 'catalog';

export type NeonBucketConfig = {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
};

/** The configuration, or null when this deployment has no bucket. */
export function readBucketConfig(): NeonBucketConfig | null {
  const endpoint = process.env.AWS_ENDPOINT_URL_S3;
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (!endpoint || !accessKeyId || !secretAccessKey) return null;

  return {
    endpoint,
    region: process.env.AWS_REGION ?? 'us-east-2',
    accessKeyId,
    secretAccessKey,
  };
}

let cached: { key: string; client: S3Client } | null = null;

function client(config: NeonBucketConfig): S3Client {
  // Keyed on the endpoint so a credential change in a long-lived process
  // produces a new client rather than a stale one.
  const key = `${config.endpoint}:${config.accessKeyId}`;
  if (cached?.key === key) return cached.client;

  const next = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    // Neon's endpoint is a single host serving every bucket by path, not the
    // per-bucket subdomains AWS uses. Without this the SDK would address
    // `https://catalog.<host>`, which does not resolve.
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });

  cached = { key, client: next };
  return next;
}

/**
 * Writes one object.
 *
 * `Cache-Control` is set here rather than on read because the proxy in front
 * of this can only pass on what the object carries, and because an object
 * read directly — which a `public_read` bucket permits — should be cacheable
 * too. Keys contain a UUID and are never rewritten, so `immutable` is a
 * statement of fact rather than an optimistic one.
 */
export async function putObject(
  key: string,
  body: Uint8Array,
  contentType: string,
  config: NeonBucketConfig
): Promise<void> {
  await client(config).send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: 'public, max-age=31536000, immutable',
    })
  );
}

export async function deleteObject(key: string, config: NeonBucketConfig): Promise<void> {
  await client(config).send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
}

export type FetchedObject = {
  body: Uint8Array;
  contentType: string;
  etag: string | null;
};

/**
 * Reads one object, or null when it is not there.
 *
 * A missing object is not an exception: the media route turns it into a 404,
 * and a product whose photograph has been removed should render as a gap
 * rather than a 500 on the whole page.
 */
export async function getObject(
  key: string,
  config: NeonBucketConfig
): Promise<FetchedObject | null> {
  try {
    const result = await client(config).send(
      new GetObjectCommand({ Bucket: BUCKET, Key: key })
    );
    if (!result.Body) return null;

    return {
      body: await result.Body.transformToByteArray(),
      contentType: result.ContentType ?? 'application/octet-stream',
      etag: result.ETag ?? null,
    };
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (name === 'NoSuchKey' || name === 'NotFound') return null;
    throw error;
  }
}

/**
 * The public address of a stored object.
 *
 * Our own path, not Neon's. The bucket is readable anonymously and its URL
 * would work — but Neon has no CDN and serves every read from one region,
 * measured at roughly three times the latency of an edge-cached asset. This
 * path is handled by a route that can sit behind Vercel's cache while the
 * bytes stay in Neon.
 */
export function publicUrlFor(key: string): string {
  return `/api/v1/media/${key}`;
}

/** The storage key behind one of our media paths, or null if it is not one. */
export function keyFromPublicUrl(url: string): string | null {
  const marker = '/api/v1/media/';
  const at = url.indexOf(marker);
  return at === -1 ? null : url.slice(at + marker.length);
}
