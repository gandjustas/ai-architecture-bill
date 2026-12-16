-- Этап сборки и причина отмены.

-- Признак «сборка начата»: NULL — не начата, иначе момент начала. После начала сборки
-- заказ (и оплаченный, и неоплаченный) отменить нельзя.
ALTER TABLE orders ADD COLUMN assembly_started_at TIMESTAMPTZ;

-- Причина отмены (её указывает тот, кто отменяет) и кто отменил.
-- Для заказов, отменённых до этой миграции, значения остаются NULL.
ALTER TABLE orders ADD COLUMN cancel_reason TEXT;
ALTER TABLE orders ADD COLUMN cancelled_by INTEGER REFERENCES users (id);

-- Причина указывается и в возврате.
ALTER TABLE refunds ADD COLUMN reason TEXT;
