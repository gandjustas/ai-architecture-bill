-- Новые роли персонала: менеджер и поддержка.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('customer', 'manager', 'support', 'admin'));
