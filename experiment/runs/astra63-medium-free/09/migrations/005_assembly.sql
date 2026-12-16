BEGIN;

ALTER TABLE orders
  ADD COLUMN assembly_started boolean NOT NULL DEFAULT false,
  ADD COLUMN cancellation_reason text,
  ADD CONSTRAINT orders_assembly_state CHECK (NOT assembly_started OR status <> 'cancelled'),
  -- Старые отмены остаются без причины. Проверка действует для новых записей и изменений.
  ADD CONSTRAINT orders_cancellation_reason CHECK (
    (status = 'cancelled') = (cancellation_reason IS NOT NULL)
    AND length(trim(cancellation_reason)) BETWEEN 1 AND 500
  ) NOT VALID;

COMMIT;
