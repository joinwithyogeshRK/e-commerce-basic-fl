import { z } from 'zod';
import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { toNumericString } from '@/core/money';
import { checkout } from '@/modules/orders/checkout-service';
import { operationKeySchema } from '@/modules/cart/validation';

export const runtime = 'nodejs';

/**
 * Places the order.
 *
 * Note what the body does NOT contain: no price, no subtotal, no total, no
 * cart id, no customer id. The cart is the caller's own active cart, the
 * address must belong to them, and every amount is computed server-side.
 *
 * `acknowledgedPrices` is the one price-shaped field, and it cannot lower a
 * charge: it only records which changed prices the customer has already been
 * shown, so placement is refused when something moved without them seeing it.
 */
const bodySchema = z.object({
  addressId: z.uuid(),
  email: z.email().max(320).nullish(),
  /** Overrides the address phone for this order only. */
  phone: z.string().trim().max(32).nullish(),
  acknowledgedPrices: z.record(z.uuid(), z.int()).optional(),
  /**
   * A discount code as typed. Only ever a code — what it is worth is decided
   * from the coupon row, so this cannot be used to name a price.
   */
  couponCode: z.string().trim().min(1).max(64).optional(),
  operationKey: operationKeySchema,
});

type Body = z.infer<typeof bodySchema>;

export const POST = route<Body>(
  {
    auth: 'required',
    // The tightest existing policy: order placement is the most expensive
    // operation in the application and the most attractive to abuse.
    rateLimit: POLICIES.checkout,
    schemas: { body: bodySchema },
    status: 201,
  },
  async ({ body, principal }) => {
    const { order, replayed } = await checkout(
      principal!.userId,
      {
        addressId: body.addressId,
        email: body.email,
        phone: body.phone,
        acknowledgedPrices: body.acknowledgedPrices,
        couponCode: body.couponCode,
      },
      body.operationKey
    );

    return {
      orderNumber: order.orderNumber,
      status: order.status,
      paymentStatus: order.paymentStatus,
      currency: order.currency,
      grandTotal: toNumericString(order.grandTotal),
      /** Stock is held only until this moment. Already ISO — see PlacedOrder. */
      reservationExpiresAt: order.reservationExpiresAt,
      replayed,
      // No payment session, no redirect URL, no provider reference. Payment
      // is a separate phase; this order is awaiting it.
      payment: { required: true, provider: null, status: 'pending' },
    };
  }
);
