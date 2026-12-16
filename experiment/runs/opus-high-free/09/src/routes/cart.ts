import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { conflict, notFound } from '../errors';
import { asyncHandler, idSchema, parse } from '../http';
import { authenticate, currentUser, requirePermission } from '../middleware/auth';
import { Currency, MIN_PAYMENT_MINOR } from '../money';
import { isKnownPromoCode, normalizePromoCode, priceOrder } from '../pricing';

const setQuantitySchema = z.object({
  quantity: z.number().int().min(1).max(10_000),
});

interface CartRow {
  productId: number;
  name: string;
  priceMinor: number;
  currency: Currency;
  quantity: number;
  stock: number;
  isActive: boolean;
}

/**
 * A cart is single-currency, like the order made from it. It can still end up
 * mixed if an admin changes a product's currency later; then there is no total
 * and checkout is refused until the buyer fixes the cart.
 */
async function loadCart(userId: number, rawPromoCode?: string) {
  const { rows } = await pool.query<CartRow>(
    `SELECT p.id          AS "productId",
            p.name,
            p.price_minor AS "priceMinor",
            p.currency,
            ci.quantity,
            p.stock,
            p.is_active   AS "isActive"
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
      WHERE ci.user_id = $1
      ORDER BY ci.added_at, p.id`,
    [userId],
  );
  const items = rows.map((r) => ({
    productId: r.productId,
    name: r.name,
    currency: r.currency,
    unitPriceMinor: r.priceMinor,
    quantity: r.quantity,
    lineTotalMinor: r.priceMinor * r.quantity,
    // Prices and availability are current, not reserved: the final check happens at checkout.
    available: r.isActive && r.stock >= r.quantity,
  }));
  const currencies = [...new Set(items.map((i) => i.currency))];
  const mixedCurrencies = currencies.length > 1;
  const currency = mixedCurrencies ? null : (currencies[0] ?? null);

  // Preview of the checkout price with the same rules; final price is fixed at checkout.
  const promoCode = normalizePromoCode(rawPromoCode);
  const promoCodeValid = promoCode === null ? null : isKnownPromoCode(promoCode);
  const pricing = currency
    ? priceOrder(
        items.reduce((sum, i) => sum + i.lineTotalMinor, 0),
        currency,
        promoCodeValid ? promoCode : null,
      )
    : null;

  // Informational: an order whose total after discount is below this can be placed but not paid.
  const minimumPaymentMinor = currency ? MIN_PAYMENT_MINOR[currency] : null;
  return {
    items,
    currency,
    mixedCurrencies,
    subtotalMinor: pricing?.subtotalMinor ?? null,
    discountMinor: pricing?.discountMinor ?? null,
    discountType: pricing?.discountType ?? null,
    discountPercent: pricing?.discountPercent ?? null,
    promoCode,
    promoCodeValid,
    totalMinor: pricing?.totalMinor ?? null,
    minimumPaymentMinor,
    meetsMinimumPayment:
      pricing !== null && minimumPaymentMinor !== null && pricing.totalMinor >= minimumPaymentMinor,
  };
}

const cartQuerySchema = z.object({ promoCode: z.string().max(64).optional() });

export const cartRouter = Router();
// Staff roles (manager, support) are not shoppers and have no cart.
cartRouter.use(authenticate, requirePermission('cart:use'));

/** `?promoCode=SALE20` previews the discount the code would give at checkout. */
cartRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { promoCode } = parse(cartQuerySchema, req.query);
    res.json(await loadCart(currentUser(req).id, promoCode));
  }),
);

/** Sets the quantity of a product in the cart (adds it if missing). */
cartRouter.put(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = parse(idSchema, req.params.productId);
    const { quantity } = parse(setQuantitySchema, req.body);

    const { rows } = await pool.query<{ stock: number; currency: Currency }>(
      'SELECT stock, currency FROM products WHERE id = $1 AND is_active',
      [productId],
    );
    const product = rows[0];
    if (!product) throw notFound('Product not found');

    // Early feedback; checkout re-validates under lock.
    const { rows: others } = await pool.query<{ currency: Currency }>(
      `SELECT DISTINCT p.currency
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
        WHERE ci.user_id = $1 AND ci.product_id <> $2`,
      [user.id, productId],
    );
    const foreign = others.find((o) => o.currency !== product.currency);
    if (foreign) {
      throw conflict('currency_mismatch', 'The cart already contains items priced in another currency', {
        productId,
        productCurrency: product.currency,
        cartCurrency: foreign.currency,
      });
    }

    if (product.stock < quantity) {
      throw conflict('insufficient_stock', 'Not enough items in stock', {
        productId,
        requested: quantity,
        available: product.stock,
      });
    }

    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, productId, quantity],
    );
    res.json(await loadCart(user.id));
  }),
);

cartRouter.delete(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = parse(idSchema, req.params.productId);
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [user.id, productId]);
    res.json(await loadCart(user.id));
  }),
);

cartRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    await pool.query('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    res.json(await loadCart(user.id));
  }),
);
