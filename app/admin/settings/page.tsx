import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import {
  readCheckoutPolicyOverride,
  resolveCheckoutPolicy,
} from '@/modules/platform/store-settings';
import CheckoutPolicyForm from '@/components/admin/CheckoutPolicyForm';
import BundleOfferForm from '@/components/admin/BundleOfferForm';
import { getDb } from '@/core/db/client';
import { eq } from 'drizzle-orm';
import { storeSettings } from '@/modules/platform/schema';
import { BUNDLE_OFFER_KEY, bundleOfferSchema } from '@/modules/platform/bundle-offer';
import { readRazorpayConfig } from '@/modules/payments/razorpay';
import { readShiprocketConfig } from '@/modules/shipping/shiprocket';
import { PARCEL_DEFAULTS } from '@/modules/shipping/shipping-service';
import { toNumericString } from '@/core/money';
import SettingsView, { type SettingGroup } from '@/components/admin/SettingsView';

export const metadata: Metadata = { title: 'Settings' };
export const dynamic = 'force-dynamic';

/**
 * Deployment configuration, as it actually is.
 *
 * Nothing on this page reads a secret value — only whether one is present.
 * `readRazorpayConfig` returns the key material and it is deliberately not
 * passed through to the view; a settings screen that renders a key secret is
 * a key secret in every browser cache and screenshot of this page.
 */
export default async function AdminSettingsPage() {
  await requirePermissionPage(PERMISSIONS.SETTINGS_WRITE, '/admin/settings');

  const [policy, override, bundleRow] = await Promise.all([
    resolveCheckoutPolicy(),
    readCheckoutPolicyOverride(),
    // Read raw, not through `readBundleOffer` — that hides an offer which
    // is disabled or out of window, which is exactly the one an operator
    // has come here to edit.
    getDb()
      .select({ value: storeSettings.value })
      .from(storeSettings)
      .where(eq(storeSettings.key, BUNDLE_OFFER_KEY))
      .limit(1),
  ]);

  const storedBundle = bundleRow[0] ? bundleOfferSchema.safeParse(bundleRow[0].value) : null;
  const razorpay = readRazorpayConfig();
  const shiprocket = readShiprocketConfig();
  const env = process.env;

  const shippingValue =
    policy.shipping.mode === 'flat'
      ? `Flat ${toNumericString(policy.shipping.amount)}`
      : policy.shipping.mode === 'free'
        ? 'Free on every order'
        : policy.shipping.mode === 'courier'
          ? 'Quoted live by the courier'
          : 'Not set';

  const taxValue =
    policy.tax.mode === 'exclusive'
      ? `${(policy.tax.bps / 100).toFixed(2)}% added at checkout`
      : policy.tax.mode === 'inclusive'
        ? `${(policy.tax.bps / 100).toFixed(2)}% already in prices`
        : policy.tax.mode === 'none'
          ? 'No tax applies'
          : 'Not set';

  const smsProvider = env.SMS_MOCK_MODE ? 'mock (forced)' : (env.SMS_PROVIDER ?? 'mock');
  const smsLive = smsProvider !== 'mock' && smsProvider !== 'mock (forced)';

  const groups: SettingGroup[] = [
    {
      title: 'Checkout',
      blurb:
        'Shipping and tax. Until both are decided, checkout refuses to price an order rather than charging a figure nobody agreed to.',
      rows: [
        {
          label: 'Shipping',
          value: shippingValue,
          state: policy.shipping.mode === 'unconfigured' ? 'missing' : 'ok',
          variable: 'CHECKOUT_SHIPPING_MODE · CHECKOUT_SHIPPING_FLAT_MINOR',
        },
        {
          label: 'Tax',
          value: taxValue,
          state: policy.tax.mode === 'unconfigured' ? 'missing' : 'ok',
          variable: 'CHECKOUT_TAX_MODE · CHECKOUT_TAX_BPS',
        },
        {
          label: 'Orders can be placed',
          value: policy.configured ? 'Yes' : 'No',
          state: policy.configured ? 'ok' : 'missing',
        },
      ],
      missing: policy.missing,
    },
    {
      title: 'Payments',
      blurb:
        'Razorpay. An order is marked paid only when Razorpay’s servers post a signed payment.captured webhook — never by the browser, and never by this application on its own.',
      rows: [
        {
          label: 'Provider',
          value: razorpay.configured ? 'Razorpay' : 'None',
          state: razorpay.configured ? 'ok' : 'missing',
        },
        {
          label: 'Key id',
          value: razorpay.configured ? 'Set' : 'Missing',
          state: razorpay.configured ? 'ok' : 'missing',
          variable: 'RAZORPAY_KEY_ID',
        },
        {
          label: 'Key secret',
          value: razorpay.configured ? 'Set' : 'Missing',
          state: razorpay.configured ? 'ok' : 'missing',
          variable: 'RAZORPAY_KEY_SECRET',
          note: 'Never rendered here, only checked for presence.',
        },
        {
          label: 'Webhook secret',
          value: razorpay.configured ? 'Set' : 'Missing',
          state: razorpay.configured ? 'ok' : 'missing',
          variable: 'RAZORPAY_WEBHOOK_SECRET',
          note: 'Point Razorpay at /api/v1/webhooks/razorpay and subscribe to payment.captured and payment.failed.',
        },
        {
          label: 'Payment methods',
          value: 'Enabled in the Razorpay Dashboard',
          state: 'neutral',
          note:
            'Keys alone do not turn methods on. In Dashboard → Account & Settings → ' +
            'Payment Methods, switch on UPI, Cards, Netbanking and Wallets. Checkout ' +
            'already asks for UPI QR, UPI app intent (Google Pay, PhonePe, Paytm) and ' +
            'typed UPI IDs, and puts UPI above cards — but it can only show what the ' +
            'account has enabled.',
        },
      ],
      missing: razorpay.configured
        ? []
        : razorpay.missing.map((m) => `${m} is not set — the Pay button stays hidden.`),
    },
    {
      title: 'Delivery',
      blurb:
        'Shiprocket books the parcel and reports every courier scan. With CHECKOUT_SHIPPING_MODE=courier the delivery charge is whatever a courier quotes for that parcel to that PIN code — never a figure this application chose.',
      rows: [
        {
          label: 'Provider',
          value: shiprocket.configured ? 'Shiprocket' : 'None',
          state: shiprocket.configured ? 'ok' : 'missing',
        },
        {
          label: 'API user',
          value: shiprocket.configured ? 'Set' : 'Missing',
          state: shiprocket.configured ? 'ok' : 'missing',
          variable: 'SHIPROCKET_EMAIL · SHIPROCKET_PASSWORD',
          note: 'Shiprocket has no API keys — the credentials are an account login. Use a dedicated API user so it can be revoked on its own.',
        },
        {
          label: 'Pickup location',
          value: env.SHIPROCKET_PICKUP_LOCATION ?? 'Not set',
          state: env.SHIPROCKET_PICKUP_LOCATION ? 'ok' : 'missing',
          variable: 'SHIPROCKET_PICKUP_LOCATION',
          note: 'The nickname configured in the Shiprocket dashboard, not an address. A mismatch is rejected at booking.',
        },
        {
          label: 'Pickup PIN code',
          value: env.SHIPROCKET_PICKUP_POSTCODE ?? 'Not set',
          state: env.SHIPROCKET_PICKUP_POSTCODE ? 'ok' : 'missing',
          variable: 'SHIPROCKET_PICKUP_POSTCODE',
        },
        {
          label: 'Webhook secret',
          value: shiprocket.configured ? 'Set' : 'Missing',
          state: shiprocket.configured ? 'ok' : 'missing',
          variable: 'SHIPROCKET_WEBHOOK_TOKEN',
          note: 'Point Shiprocket at /api/v1/webhooks/shiprocket and give it this value as x-api-key.',
        },
        {
          label: 'Assumed parcel',
          value: `${PARCEL_DEFAULTS.perItemKg}kg per item`,
          state: 'neutral',
          note: `${PARCEL_DEFAULTS.lengthCm} × ${PARCEL_DEFAULTS.breadthCm} × ${PARCEL_DEFAULTS.heightCm}cm base. A placeholder — real weights belong on each variant, and the courier bills on the greater of actual and volumetric weight.`,
        },
      ],
      missing: shiprocket.configured
        ? []
        : shiprocket.missing.map((m) => `${m} is not set — orders cannot be sent to a courier.`),
    },
    {
      title: 'Sign-in',
      blurb:
        'Customers sign in with a one-time code sent by SMS. Without a real provider, no code can be delivered and nobody outside development can sign in.',
      rows: [
        {
          label: 'SMS provider',
          value: smsProvider,
          state: smsLive ? 'ok' : 'missing',
          variable: 'SMS_PROVIDER',
        },
        {
          label: 'Delivery receipts',
          value: env.SMS_WEBHOOK_TOKEN ? 'Enabled' : 'Not set',
          state: env.SMS_WEBHOOK_TOKEN ? 'ok' : 'neutral',
          variable: 'SMS_WEBHOOK_TOKEN',
        },
      ],
      missing: smsLive
        ? []
        : [
            'SMS_PROVIDER is mock. Codes are logged and shown on screen in development, and real customers cannot sign in.',
          ],
    },
    {
      title: 'Platform',
      blurb: 'Where this deployment runs and what it is talking to.',
      rows: [
        {
          label: 'Environment',
          value: env.APP_ENV ?? env.NODE_ENV ?? 'unknown',
          state: 'neutral',
          variable: 'APP_ENV',
        },
        {
          label: 'Database driver',
          value: env.DB_DRIVER ?? 'default',
          state: 'neutral',
          variable: 'DB_DRIVER',
        },
        {
          label: 'Database',
          value: env.DATABASE_URL ? 'Connected' : 'Not set',
          state: env.DATABASE_URL ? 'ok' : 'missing',
          variable: 'DATABASE_URL',
          note: 'Presence only. The connection string is never shown.',
        },
        {
          label: 'Background jobs',
          value: env.JOB_RUNNER_TOKEN ? 'Token set' : 'Not set',
          state: env.JOB_RUNNER_TOKEN ? 'ok' : 'missing',
          variable: 'JOB_RUNNER_TOKEN',
          note: 'Expired checkout reservations are released by the job runner.',
        },
      ],
      missing: env.JOB_RUNNER_TOKEN
        ? []
        : ['JOB_RUNNER_TOKEN is not set, so stock held by abandoned checkouts is never released.'],
    },
  ];

  return (
    <div className="space-y-8">
      <CheckoutPolicyForm
        initial={override}
        fromEnvironment={override === null}
        currency={process.env.STORE_CURRENCY ?? 'INR'}
      />
      <BundleOfferForm initial={storedBundle?.success ? storedBundle.data : null} />
      <SettingsView groups={groups} />
    </div>
  );
}
