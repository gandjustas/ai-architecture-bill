-- Оплата заказа частями: несколько успешных платежей на заказ, в том числе разными способами.
--
-- payments: снимается ограничение «один успешный платёж на заказ». От переплаты защищает
-- приложение: платёж не больше неоплаченного остатка, проверка — под блокировкой строки заказа.
--
-- orders: засчитанные платежи хранит контекст orders (своя таблица, без внешнего ключа
-- на чужую схему). Заказ оплачен, когда сумма засчитанных платежей равна сумме заказа.

-- payments -------------------------------------------------------------------

DROP INDEX IF EXISTS payments.payments_one_success_per_order;

-- orders ---------------------------------------------------------------------

CREATE TABLE orders.order_payments (
    payment_id   uuid        PRIMARY KEY,
    order_id     uuid        NOT NULL REFERENCES orders.orders (id),
    amount_minor bigint      NOT NULL CHECK (amount_minor > 0),
    paid_at      timestamptz NOT NULL
);

CREATE INDEX order_payments_order_idx ON orders.order_payments (order_id, paid_at);

-- До этой миграции заказ оплачивался одним платежом на всю сумму: переносим его как единственный
-- засчитанный платёж. Однократное чтение соседней схемы допустимо только здесь, в миграции.
INSERT INTO orders.order_payments (payment_id, order_id, amount_minor, paid_at)
SELECT p.id, p.order_id, p.amount_minor, o.paid_at
  FROM payments.payments p
  JOIN orders.orders o ON o.id = p.order_id
 WHERE p.status IN ('succeeded', 'refunded')
   AND o.paid_at IS NOT NULL;

-- paid_at теперь — момент полной оплаты. Отменённый заказ мог быть оплачен частично:
-- тогда paid_at нет, а засчитанные платежи есть (и все они возвращены).
