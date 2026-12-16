BEGIN;

ALTER TABLE orders ADD COLUMN assembly_started boolean NOT NULL DEFAULT false;
UPDATE orders SET assembly_started = true WHERE status = 'delivered';

-- Старые возвраты не содержат причины. Для новых строк проверка обязательна.
ALTER TABLE refunds ADD COLUMN reason text;
ALTER TABLE refunds ADD CHECK (reason IS NOT NULL AND btrim(reason) <> '') NOT VALID;

COMMIT;
