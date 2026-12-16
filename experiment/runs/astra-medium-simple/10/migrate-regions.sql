BEGIN;

-- У прежних записей адрес и регион неизвестны до заполнения фактическими данными.
ALTER TABLE users ADD COLUMN region text CHECK (btrim(region) <> '');
ALTER TABLE orders
  ADD COLUMN delivery_region text CHECK (btrim(delivery_region) <> ''),
  ADD COLUMN delivery_address text CHECK (btrim(delivery_address) <> '');

COMMIT;
