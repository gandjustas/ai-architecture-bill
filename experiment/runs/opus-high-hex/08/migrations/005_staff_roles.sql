-- Роли сотрудников: менеджер (видит все заказы) и поддержка (видит все платежи).
-- Ограничение столбца role из 001 PostgreSQL назвал users_role_check.

ALTER TABLE users.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users.users
    ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));

CREATE INDEX IF NOT EXISTS users_created_idx ON users.users (created_at DESC, id DESC);
