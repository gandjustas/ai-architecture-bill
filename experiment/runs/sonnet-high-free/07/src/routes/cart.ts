import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requirePermission } from '../auth';
import { pool } from '../db';
import type { Currency } from '../currency';
import { asyncHandler, HttpError } from '../errors';
import { calculatePricing, normalizePromoCode } from '../pricing';
import { idParam } from './common';

export const cartRouter = Router();

// Корзина есть только у покупателя.
cartRouter.use(authenticate, requirePermission('cart:use'));

const quantity = z.number().int().min(1).max(1000);
const addBody = z.object({ productId: idParam, quantity: quantity.default(1) });
const setBody = z.object({ quantity });
const previewQuery = z.object({ promoCode: z.string().trim().max(50).optional() });

/**
 * Корзина. `totalKopecks` — сумма позиций ДО скидки. `pricing` — предварительный расчёт того,
 * что получится при оформлении (скидка за объём; с ?promoCode=SALE20 — и промокод); null для
 * пустой или смешанной по валютам корзины. Расчёт общий с оформлением заказа (src/pricing.ts).
 */
async function loadCart(userId: number, promoCode: string | null = null) {
  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.price_kopecks, p.currency, p.stock, p.is_active, ci.quantity
     FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1
     ORDER BY ci.added_at, p.id`,
    [userId],
  );
  const items = rows.map((r) => ({
    productId: r.id,
    name: r.name,
    priceKopecks: r.price_kopecks,
    currency: r.currency as Currency,
    quantity: r.quantity,
    lineTotalKopecks: r.price_kopecks * r.quantity,
    available: r.is_active ? r.stock : 0,
  }));
  // Итог имеет смысл только в одной валюте. Смешанная корзина возможна лишь если администратор
  // сменил валюту товара после добавления; тогда итог не считается, а оформление заказа вернёт 409.
  const currencies = [...new Set(items.map((i) => i.currency))];
  const mixedCurrencies = currencies.length > 1;
  const subtotal = mixedCurrencies ? null : items.reduce((sum, i) => sum + i.lineTotalKopecks, 0);
  const pricing =
    subtotal === null || items.length === 0 ? null : calculatePricing(subtotal, currencies[0], promoCode);
  return {
    items,
    currency: currencies.length === 1 ? currencies[0] : null,
    mixedCurrencies,
    totalKopecks: subtotal,
    pricing,
  };
}

/**
 * Проверка, что товар доступен, его хватает для желаемого количества и его валюта совпадает
 * с валютой остальных товаров корзины (в одном заказе нельзя смешивать валюты).
 */
async function assertCanPut(userId: number, productId: number, wanted: number): Promise<void> {
  const { rows } = await pool.query('SELECT stock, is_active, currency FROM products WHERE id = $1', [productId]);
  const p = rows[0];
  if (!p || !p.is_active) throw new HttpError(404, 'product_not_found', 'Товар не найден');

  const other = await pool.query(
    `SELECT DISTINCT p2.currency
     FROM cart_items ci JOIN products p2 ON p2.id = ci.product_id
     WHERE ci.user_id = $1 AND ci.product_id <> $2 AND p2.currency <> $3`,
    [userId, productId, p.currency],
  );
  if (other.rowCount) {
    throw new HttpError(
      409,
      'currency_mismatch',
      'В одном заказе нельзя смешивать товары в разных валютах: сначала очистите корзину или уберите товары другой валюты',
      { cartCurrencies: other.rows.map((r) => r.currency), productCurrency: p.currency },
    );
  }

  if (p.stock < wanted) {
    throw new HttpError(409, 'insufficient_stock', `На складе доступно только ${p.stock} шт.`, {
      productId,
      available: p.stock,
    });
  }
}

cartRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { promoCode } = previewQuery.parse(req.query);
    res.json(await loadCart(currentUser(req).id, normalizePromoCode(promoCode)));
  }),
);

/** Добавить товар (количество суммируется с уже лежащим в корзине). */
cartRouter.post(
  '/items',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const { productId, quantity: qty } = addBody.parse(req.body);

    const existing = await pool.query(
      'SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2',
      [user.id, productId],
    );
    const total = (existing.rows[0]?.quantity ?? 0) + qty;
    if (total > 1000) throw new HttpError(400, 'quantity_too_large', 'Не более 1000 шт. одного товара');
    await assertCanPut(user.id, productId, total);

    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, productId, total],
    );
    res.status(201).json(await loadCart(user.id));
  }),
);

/** Установить количество товара в корзине. */
cartRouter.put(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = idParam.parse(req.params.productId);
    const { quantity: qty } = setBody.parse(req.body);
    await assertCanPut(user.id, productId, qty);
    await pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, productId, qty],
    );
    res.json(await loadCart(user.id));
  }),
);

cartRouter.delete(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const productId = idParam.parse(req.params.productId);
    await pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [user.id, productId]);
    res.json(await loadCart(user.id));
  }),
);

cartRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    await pool.query('DELETE FROM cart_items WHERE user_id = $1', [currentUser(req).id]);
    res.status(204).end();
  }),
);
