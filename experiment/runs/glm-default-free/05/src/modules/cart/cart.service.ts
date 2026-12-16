import { pool, withTransaction } from '../../db/pool';
import { Currency } from '../../lib/currency';
import { HttpError } from '../../lib/errors';

interface CartRow {
  product_id: number;
  quantity: number;
  name: string;
  currency: Currency;
  price_minor: string;
  stock: number;
}

export interface CartItemDto {
  productId: number;
  name: string;
  currency: Currency;
  priceMinor: number;
  quantity: number;
  stock: number;
  totalMinor: number;
}

export interface CartDto {
  /** Валюта корзины (null, если корзина пуста); смешивание валют запрещено. */
  currency: Currency | null;
  items: CartItemDto[];
  totalMinor: number;
}

function toDto(rows: CartRow[]): CartDto {
  const items = rows.map((row) => ({
    productId: row.product_id,
    name: row.name,
    currency: row.currency,
    priceMinor: Number(row.price_minor),
    quantity: row.quantity,
    stock: row.stock,
    totalMinor: Number(row.price_minor) * row.quantity,
  }));
  return {
    currency: items[0]?.currency ?? null,
    items,
    totalMinor: items.reduce((sum, item) => sum + item.totalMinor, 0),
  };
}

async function loadCart(userId: number): Promise<CartDto> {
  const { rows } = await pool.query<CartRow>(
    `SELECT ci.product_id, ci.quantity, p.name, p.currency, p.price_minor, p.stock
     FROM cart_items ci
     JOIN products p ON p.id = ci.product_id
     WHERE ci.user_id = $1
     ORDER BY ci.product_id`,
    [userId],
  );
  return toDto(rows);
}

/** Добавление товара в корзину с проверкой остатка (с учётом уже лежащего). */
export async function addToCart(userId: number, productId: number, quantity: number): Promise<CartDto> {
  return withTransaction(async (client) => {
    const { rows: productRows } = await client.query<{ stock: number; currency: Currency }>(
      'SELECT stock, currency FROM products WHERE id = $1 FOR UPDATE',
      [productId],
    );
    if (!productRows[0]) throw new HttpError(404, 'Товар не найден');
    const product = productRows[0];

    // В корзине (и в будущем заказе) допустима только одна валюта.
    const { rows: currencyRows } = await client.query<{ currency: Currency }>(
      `SELECT DISTINCT p.currency
       FROM cart_items ci
       JOIN products p ON p.id = ci.product_id
       WHERE ci.user_id = $1`,
      [userId],
    );
    const foreignCurrency = currencyRows.find((row) => row.currency !== product.currency);
    if (foreignCurrency) {
      throw new HttpError(
        409,
        `В корзине уже есть товары в валюте ${foreignCurrency.currency}; в одной корзине нельзя смешивать валюты`,
        { cartCurrency: foreignCurrency.currency, productCurrency: product.currency },
      );
    }

    const { rows: existingRows } = await client.query<{ quantity: number }>(
      'SELECT quantity FROM cart_items WHERE user_id = $1 AND product_id = $2 FOR UPDATE',
      [userId, productId],
    );
    const newQuantity = (existingRows[0]?.quantity ?? 0) + quantity;
    if (newQuantity > productRows[0].stock) {
      throw new HttpError(409, 'Недостаточно товара на складе', {
        productId,
        available: productRows[0].stock,
      });
    }

    await client.query(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [userId, productId, newQuantity],
    );
  });
  // Корзину читаем после фиксации транзакции: loadCart использует общий пул,
  // которому незакоммиченные данные этого соединения не видны.
  return loadCart(userId);
}

/** Изменение количества товара в корзине. */
export async function updateCartItem(
  userId: number,
  productId: number,
  quantity: number,
): Promise<CartDto> {
  return withTransaction(async (client) => {
    const { rows: productRows } = await client.query<{ stock: number }>(
      'SELECT stock FROM products WHERE id = $1 FOR UPDATE',
      [productId],
    );
    if (!productRows[0]) throw new HttpError(404, 'Товар не найден');
    if (quantity > productRows[0].stock) {
      throw new HttpError(409, 'Недостаточно товара на складе', {
        productId,
        available: productRows[0].stock,
      });
    }

    const { rowCount } = await client.query(
      'UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND product_id = $2',
      [userId, productId, quantity],
    );
    if (!rowCount) throw new HttpError(404, 'Этого товара нет в корзине');
  });
  // Корзину читаем после фиксации транзакции (см. комментарий в addToCart).
  return loadCart(userId);
}

export async function removeFromCart(userId: number, productId: number): Promise<CartDto> {
  const { rowCount } = await pool.query(
    'DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2',
    [userId, productId],
  );
  if (!rowCount) throw new HttpError(404, 'Этого товара нет в корзине');
  return loadCart(userId);
}

export async function clearCart(userId: number): Promise<CartDto> {
  await pool.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
  return loadCart(userId);
}

export async function getCart(userId: number): Promise<CartDto> {
  return loadCart(userId);
}
