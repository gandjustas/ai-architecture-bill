import type { Migration } from '../../shared/infrastructure/migrations';

/**
 * Таблицы контекста orders. Внешних ключей на таблицы других контекстов нет:
 * идентификаторы покупателя и товара — просто ссылки по значению.
 */
export const ordersMigrations: Migration[] = [
  {
    id: 'orders_001_init',
    sql: `
      CREATE TABLE cart_items (
        customer_id text NOT NULL,
        product_id text NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (customer_id, product_id)
      );

      CREATE TABLE orders (
        id uuid PRIMARY KEY,
        customer_id text NOT NULL,
        status text NOT NULL CHECK (status IN ('pending_payment', 'paid', 'cancelled')),
        total_kopecks bigint NOT NULL CHECK (total_kopecks >= 0),
        payment_id text,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        paid_at timestamptz,
        cancelled_at timestamptz
      );
      CREATE INDEX orders_customer_idx ON orders (customer_id, created_at DESC);

      CREATE TABLE order_items (
        order_id uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
        product_id text NOT NULL,
        product_name text NOT NULL,
        unit_price_kopecks bigint NOT NULL CHECK (unit_price_kopecks >= 0),
        quantity integer NOT NULL CHECK (quantity > 0),
        PRIMARY KEY (order_id, product_id)
      );
    `,
  },
  {
    id: 'orders_002_delivery_and_refunds',
    sql: `
      ALTER TABLE orders
        ADD COLUMN refund_id text,
        ADD COLUMN delivered_at timestamptz,
        DROP CONSTRAINT orders_status_check,
        ADD CONSTRAINT orders_status_check CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled'));
    `,
  },
  {
    id: 'orders_003_currency',
    sql: `
      -- Заказы до появления валют были в рублях.
      ALTER TABLE orders ADD COLUMN currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
      ALTER TABLE orders ALTER COLUMN currency DROP DEFAULT;
    `,
  },
  {
    id: 'orders_004_assembly_and_cancellation_reason',
    sql: `
      ALTER TABLE orders
        ADD COLUMN assembly_started_at timestamptz,
        ADD COLUMN cancellation_reason text;
      -- У отменённых до этой версии заказов причины нет (NULL). Доставленные ранее заказы считаем собранными.
      UPDATE orders SET assembly_started_at = delivered_at WHERE delivered_at IS NOT NULL;
    `,
  },
  {
    id: 'orders_005_discounts',
    sql: `
      -- total_kopecks — сумма к оплате (после скидки); subtotal_kopecks — сумма позиций до скидки.
      -- Заказы до появления скидок оформлены без скидки.
      ALTER TABLE orders
        ADD COLUMN subtotal_kopecks bigint,
        ADD COLUMN discount_kopecks bigint NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0),
        ADD COLUMN discount_kind text CHECK (discount_kind IN ('large_order', 'promo_code')),
        ADD COLUMN discount_percent integer CHECK (discount_percent BETWEEN 0 AND 100),
        ADD COLUMN promo_code text;
      UPDATE orders SET subtotal_kopecks = total_kopecks;
      ALTER TABLE orders
        ALTER COLUMN subtotal_kopecks SET NOT NULL,
        ALTER COLUMN discount_kopecks DROP DEFAULT,
        ADD CONSTRAINT orders_discount_check CHECK (
          total_kopecks = subtotal_kopecks - discount_kopecks AND discount_kopecks * 2 <= subtotal_kopecks
        );
    `,
  },
];
