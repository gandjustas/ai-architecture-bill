-- Роли менеджера и поддержки.
-- customer — свои заказы; manager — все заказы; support — все платежи без права возврата;
-- admin — всё, включая отмену любых заказов и возвраты.
ALTER TABLE users.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users.users
    ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));
