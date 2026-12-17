-- 005: этап сборки заказа.
-- Флаг «сборка начата»: после его установки заказ отмене не подлежит.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN orders.assembly_started IS 'Сборка заказа начата; отмена после этого недоступна';
