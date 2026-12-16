import express, { NextFunction, Request, Response } from 'express';
import { migrate } from './schema.js';
import { HttpError } from './errors.js';
import { authRouter } from './routes/auth.js';
import { productsRouter } from './routes/products.js';
import { cartRouter } from './routes/cart.js';
import { ordersRouter } from './routes/orders.js';

export async function createApp() {
  await migrate();

  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  app.use('/auth', authRouter);
  app.use('/products', productsRouter);
  app.use('/cart', cartRouter);
  app.use('/orders', ordersRouter);

  app.use((_req, res) => res.status(404).json({ error: 'Не найдено' }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({ error: 'Некорректное JSON-тело запроса' });
    }
    // pg FK violation safety net
    if (err?.code === '23503') {
      return res.status(409).json({ error: 'Запись связана с другими данными и не может быть изменена' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  });

  return app;
}
