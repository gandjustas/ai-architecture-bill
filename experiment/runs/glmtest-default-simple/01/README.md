# Сервис заказов интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Цены и суммы — целые числа в копейках.

## Запуск

```bash
npm install
npm run build
npm start          # порт берётся из переменной окружения PORT (по умолчанию 3000)
```

Требуется переменная окружения `DATABASE_URL` со строкой подключения к PostgreSQL.
Схема создаётся автоматически при старте (`initDb`).

## Тесты

```bash
npm test
```

## API

| Метод | Путь | Описание |
|---|---|---|
| POST | `/register` | Регистрация `{email, password, role?}` (buyer/admin), возвращает `{user, token}` |
| POST | `/login` | Вход `{email, password}`, возвращает `{token}` |
| GET | `/products` | Каталог товаров (доступен всем) |
| POST | `/products` | Добавить товар `{name, price_cents, stock}` — только админ |
| GET | `/cart` | Корзина текущего пользователя с итоговой суммой |
| POST | `/cart/items` | Добавить `{product_id, qty}` в корзину |
| DELETE | `/cart/items/:productId` | Удалить товар из корзины |
| POST | `/orders` | Оформить заказ из корзины (списывает остатки, очищает корзину) |
| GET | `/orders` | Заказы: покупатель видит свои, админ — все |
| POST | `/orders/:id/pay` | Оплата картой `{card_number}` (карточный шлюз-заглушка: карта из 16 цифр проходит) |
| POST | `/orders/:id/paypal` | Начать оплату PayPal: создаёт платёж, возвращает `{payment_id, approval_url}` для одобрения покупателем |
| POST | `/orders/:id/paypal/execute` | Подтвердить PayPal-платёж после одобрения `{payment_id, payer_id}` — заказ становится `paid` |
| POST | `/orders/:id/cancel` | Отмена неоплаченного заказа (возвращает остатки на склад) |

Статусы заказа: `new` (не оплачен) → `paid` | `cancelled`.

Способ оплаты выбирает покупатель: карта — один запрос к `/pay`; PayPal — два шага
(создание платежа через `/paypal`, затем подтверждение через `/paypal/execute`).
