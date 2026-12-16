import express, { type ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { auth } from './auth.js';
import { HttpError } from './http.js';
import { orders } from './orders.js';
import { paymentHistory } from './payment-history.js';
import { cart, shop } from './shop.js';

export const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use('/auth', auth);
app.use(shop);
app.use('/cart', cart);
app.use('/orders', orders);
app.use('/payments', paymentHistory);
app.use((_req, res) => {
  res.status(404).json({ error: 'Маршрут не найден' });
});

const errors: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
  } else if (error instanceof ZodError) {
    res.status(400).json({
      error: 'Проверьте параметры запроса',
      fields: error.issues.map(issue => issue.path.join('.'))
    });
  } else if ([400, 413, 415].includes(error.status)) {
    res.status(error.status).json({ error: 'Недопустимое тело запроса' });
  } else {
    console.error('Ошибка запроса', error.code ?? error.name);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  }
};
app.use(errors);
