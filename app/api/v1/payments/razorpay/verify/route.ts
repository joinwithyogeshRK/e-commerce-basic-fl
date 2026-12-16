import { z } from 'zod';
import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { recordCheckoutCallback } from '@/modules/payments/payment-service';

export const runtime = 'nodejs';

const bodySchema = z.object({
  orderNumber: z.string().trim().min(4).max(64),
  razorpayOrderId: z.string().trim().min(4).max(128),
  razorpayPaymentId: z.string().trim().min(4).max(128),
  razorpaySignature: z.string().trim().min(16).max(256),
});

type Body = z.infer<typeof bodySchema>;

/**
 * The browser's report that Razorpay Checkout succeeded.
 *
 * This verifies the signature and records the payment id, and deliberately
 * does NOT mark the order paid. The signature proves whoever produced it
 * holds the key secret, but it arrives through a browser we do not control,
 * and a payment can be authorised and then fail to capture. The webhook is
 * the authority; this exists so the storefront can stop spinning and say
 * something true.
 */
export const POST = route<Body>(
  {
    auth: 'required',
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema },
  },
  async ({ body, principal }) =>
    recordCheckoutCallback({
      orderNumber: body.orderNumber,
      userId: principal!.userId,
      providerOrderId: body.razorpayOrderId,
      providerPaymentId: body.razorpayPaymentId,
      signature: body.razorpaySignature,
    })
);
