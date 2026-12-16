import { Router } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../db';
import { asyncHandler, HttpError, notFound } from '../errors';
import { AuthedRequest, requireAuth, requirePermission } from '../auth';
import { Currency } from '../currency';
import { calculateOrderPricing, InvalidPromoCodeError } from '../pricing';

const router = Router();
router.use(requireAuth, requirePermission('shop:buy'));

const productIdParam = z.coerce.number().int().positive();
const quantitySchema = z.object({ quantity: z.number().int().min(1).max(1000) });

async function loadCart(userId: number) {
  const result = await pool.query<{
    productId: number;
    name: string;
    priceKopecks: number;
    currency: Currency;
    quantity: number;
    stock: number;
    isActive: boolean;
  }>(
    `SELECT p.id AS "productId", p.name, p.price_kopecks AS "priceKopecks", p.currency,
            c.quantity, p.stock, p.is_active AS "isActive"
     FROM cart_items c JOIN products p ON p.id = c.product_id
     WHERE c.user_id = $1
     ORDER BY c.added_at, p.id`,
    [userId],
  );
  const items = result.rows.map((row) => ({
    ...row,
    lineTotalKopecks: row.priceKopecks * row.quantity,
    available: row.isActive && row.stock >= row.quantity,
  }));
  const currencies = [...new Set(items.map((i) => i.currency))];
  // Обычно в корзине одна валюта. Несколько возможно, только если администратор сменил валюту
  // товара после добавления в корзину; тогда оформить заказ нельзя, пока покупатель не уберёт лишнее.
  const totals: Partial<Record<Currency, number>> = {};
  for (const i of items) totals[i.currency] = (totals[i.currency] ?? 0) + i.lineTotalKopecks;
  return {
    items,
    currency: currencies.length === 1 ? currencies[0] : null,
    totalKopecks: currencies.length === 1 ? totals[currencies[0]] : currencies.length === 0 ? 0 : null,
    totals,
    mixedCurrencies: currencies.length > 1,
  };
}

// ?promoCode=SALE20 — предварительный расчёт скидки (окончательно считается при оформлении).
router.get(
  '/',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const { promoCode } = z.object({ promoCode: z.string().max(50).optional() }).parse(req.query);
    const cart = await loadCart(req.user.id);
    let pricing = null;
    if (cart.currency && cart.totalKopecks !== null && cart.totalKopecks !== undefined) {
      try {
        pricing = calculateOrderPricing(cart.totalKopecks, cart.currency, promoCode);
      } catch (err) {
        if (err instanceof InvalidPromoCodeError) {
          throw new HttpError(400, 'invalid_promo_code', 'Unknown promo code', { promoCode: err.promoCode });
        }
        throw err;
      }
    }
    // totalKopecks корзины — сумма позиций без скидки; pricing.totalKopecks — к оплате.
    res.json({ ...cart, pricing });
  }),
);

// Установить количество товара в корзине (добавить или изменить).
// Товар в другой валюте, чем уже лежащие в корзине, добавить нельзя: в заказе одна валюта.
router.put(
  '/items/:productId',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const productId = productIdParam.parse(req.params.productId);
    const { quantity } = quantitySchema.parse(req.body);
    const userId = req.user.id;
    await withTransaction(async (client) => {
      // Сериализуем изменения корзины пользователя, чтобы параллельные добавления не смешали валюты.
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
      const product = await client.query<{ currency: Currency }>(
        'SELECT currency FROM products WHERE id = $1 AND is_active',
        [productId],
      );
      if (!product.rows[0]) throw notFound('Product not found');
      const currency = product.rows[0].currency;

      const others = await client.query<{ currency: Currency }>(
        `SELECT DISTINCT p.currency FROM cart_items c JOIN products p ON p.id = c.product_id
         WHERE c.user_id = $1 AND c.product_id <> $2`,
        [userId, productId],
      );
      const conflicting = others.rows.map((r) => r.currency).filter((c) => c !== currency);
      if (conflicting.length > 0) {
        throw new HttpError(409, 'mixed_currencies', 'Cart already contains products in another currency', {
          cartCurrencies: others.rows.map((r) => r.currency),
          productCurrency: currency,
        });
      }

      // Остаток здесь не резервируется: он проверяется и списывается при оформлении заказа.
      await client.query(
        `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
        [userId, productId, quantity],
      );
    });
    res.json(await loadCart(userId));
  }),
);

router.delete(
  '/items/:productId',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const productId = productIdParam.parse(req.params.productId);
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [req.user.id, productId]);
    res.json(await loadCart(req.user.id));
  }),
);

router.delete(
  '/',
  asyncHandler<AuthedRequest>(async (req, res) => {
    await pool.query('DELETE FROM cart_items WHERE user_id = $1', [req.user.id]);
    res.status(204).end();
  }),
);

export default router;
