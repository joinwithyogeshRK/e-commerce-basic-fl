import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { getCheckoutPolicy } from '@/modules/orders/checkout-config';
import { readRazorpayConfig } from '@/modules/payments/razorpay';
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

  const policy = getCheckoutPolicy();
  const razorpay = readRazorpayConfig();
  const env = process.env;

  const shippingValue =
    policy.shipping.mode === 'flat'
      ? `Flat ${toNumericString(policy.shipping.amount)}`
      : policy.shipping.mode === 'free'
        ? 'Free on every order'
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
      ],
      missing: razorpay.configured
        ? []
        : razorpay.missing.map((m) => `${m} is not set — the Pay button stays hidden.`),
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

  return <SettingsView groups={groups} />;
}
