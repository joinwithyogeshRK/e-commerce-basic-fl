import { defineConfig } from "@neon/config/v1";

/**
 * Neon infrastructure for ATLASCO.
 *
 * Declared here rather than clicked together in the console, so the services
 * this app depends on are reviewable in the diff and reproducible on a new
 * branch.
 */
export default defineConfig({
  preview: {
    // No live-updating surface consumes this yet — see docs/NEON.md.
    realtime: true,
  },

  // Authentication is phone + SMS OTP, owned by `modules/identity` and backed
  // by server-side sessions in our own tables. Neon Auth would be a second,
  // competing source of identity.
  auth: false,

  // Declared, unused. The storefront has no AI feature: the "assistant" that
  // used to sit on it was a canned responder with no model behind it and was
  // removed. Nothing should call this until there is a real use for it.
  aiGateway: true,

  /**
   * Buckets mirror the three created in the console. Product imagery is
   * currently served from `public/`, which ships it inside the deployment
   * bundle; moving it here is what these are for.
   *
   * NOTE: `acessories` is spelled as it was created in the console. Bucket
   * names cannot be renamed in place, so it is matched rather than corrected
   * — see docs/NEON.md if you would rather recreate it as `accessories`.
   */
  buckets: {
    clothes: { access: "private" },
    acessories: { access: "private" },
    shoes: { access: "private" },
  },

  branch: (branch) => {
    if (branch.isDefault) {
      return {};
    }
    if (!branch.exists) {
      // Preview branches expire on their own so a stale one cannot linger.
      return { ttl: "7d" };
    }
    return {};
  },
});
