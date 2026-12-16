import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, notFound } from '../errors';
import { PayPalApiError, paypalClient } from '../paypalGateway';

/**
 * Эндпоинты, имитирующие сайт PayPal. Монтируются только вне production.
 * POST /stub/paypal/orders/:paypalOrderId/approve  {payerEmail}
 */
const router = Router();

const approveSchema = z.object({ payerEmail: z.string().email().default('buyer@example.com') });

router.post(
  '/orders/:paypalOrderId/approve',
  asyncHandler(async (req, res) => {
    const { payerEmail } = approveSchema.parse(req.body ?? {});
    try {
      res.json(paypalClient.approve(req.params.paypalOrderId, payerEmail));
    } catch (err) {
      if (err instanceof PayPalApiError) throw notFound(err.message);
      throw err;
    }
  }),
);

export default router;
