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
  {
    id: 'orders_006_partial_payments',
    sql: `
      -- Заказ оплачивается частями: все успешные платежи и их возвраты.
      CREATE TABLE order_payments (
        order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        payment_id text NOT NULL,
        amount_kopecks bigint NOT NULL CHECK (amount_kopecks > 0),
        paid_at timestamptz NOT NULL,
        PRIMARY KEY (order_id, payment_id)
      );
      CREATE TABLE order_refunds (
        order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        refund_id text NOT NULL,
        payment_id text NOT NULL,
        amount_kopecks bigint NOT NULL CHECK (amount_kopecks > 0),
        PRIMARY KEY (order_id, refund_id),
        UNIQUE (order_id, payment_id),
        FOREIGN KEY (order_id, payment_id) REFERENCES order_payments(order_id, payment_id)
      );
      -- Раньше у заказа был один платёж на всю сумму.
      INSERT INTO order_payments (order_id, payment_id, amount_kopecks, paid_at)
        SELECT id, payment_id, total_kopecks, COALESCE(paid_at, updated_at) FROM orders WHERE payment_id IS NOT NULL;
      INSERT INTO order_refunds (order_id, refund_id, payment_id, amount_kopecks)
        SELECT id, refund_id, payment_id, total_kopecks FROM orders WHERE refund_id IS NOT NULL AND payment_id IS NOT NULL;
      ALTER TABLE orders ADD COLUMN paid_kopecks bigint NOT NULL DEFAULT 0;
      UPDATE orders o SET paid_kopecks = p.total
        FROM (SELECT order_id, sum(amount_kopecks) AS total FROM order_payments GROUP BY order_id) p
        WHERE p.order_id = o.id;
      ALTER TABLE orders
        DROP COLUMN payment_id,
        DROP COLUMN refund_id,
        -- Переплата запрещена и на уровне БД.
        ADD CONSTRAINT orders_no_overpayment CHECK (paid_kopecks >= 0 AND paid_kopecks <= total_kopecks);
    `,
  },
  {
    id: 'orders_007_delivery_address',
    sql: `
      -- Адрес доставки; его регион (ISO 3166-2) — регион заказа. У заказов, оформленных раньше, адреса нет.
      ALTER TABLE orders
        ADD COLUMN delivery_region text CHECK (delivery_region ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
        ADD COLUMN delivery_city text,
        ADD COLUMN delivery_street text,
        ADD COLUMN delivery_postal_code text,
        ADD CONSTRAINT orders_delivery_address_complete CHECK (
          (delivery_region IS NULL AND delivery_city IS NULL AND delivery_street IS NULL AND delivery_postal_code IS NULL)
          OR (delivery_region IS NOT NULL AND delivery_city IS NOT NULL AND delivery_street IS NOT NULL)
        );
      CREATE INDEX orders_region_idx ON orders (delivery_region, created_at DESC);
    `,
  },
  {
    id: 'orders_008_item_returns',
    sql: `
      -- Возврат части позиций без отмены заказа: возвратов может быть несколько, по одному платежу — тоже.
      CREATE TABLE order_returns (
        order_id uuid NOT NULL REFERENCES orders (id),
        return_id uuid NOT NULL,
        amount_kopecks bigint NOT NULL CHECK (amount_kopecks >= 0),
        reason text NOT NULL,
        created_at timestamptz NOT NULL,
        PRIMARY KEY (order_id, return_id)
      );
      CREATE TABLE order_return_items (
        order_id uuid NOT NULL,
        return_id uuid NOT NULL,
        product_id text NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        PRIMARY KEY (order_id, return_id, product_id),
        FOREIGN KEY (order_id, return_id) REFERENCES order_returns (order_id, return_id)
      );
      ALTER TABLE order_refunds
        DROP CONSTRAINT order_refunds_order_id_payment_id_key,
        ADD COLUMN return_id uuid,
        ADD CONSTRAINT order_refunds_return_fk FOREIGN KEY (order_id, return_id) REFERENCES order_returns (order_id, return_id);
      -- Все возвраты по заказу в сумме не больше оплаченного — и на уровне БД.
      ALTER TABLE orders ADD COLUMN refunded_kopecks bigint NOT NULL DEFAULT 0;
      UPDATE orders o SET refunded_kopecks = r.total
        FROM (SELECT order_id, sum(amount_kopecks) AS total FROM order_refunds GROUP BY order_id) r
        WHERE r.order_id = o.id;
      ALTER TABLE orders ADD CONSTRAINT orders_refunds_within_paid CHECK (refunded_kopecks >= 0 AND refunded_kopecks <= paid_kopecks);
    `,
  },
];
