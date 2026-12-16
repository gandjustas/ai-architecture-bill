import express from 'express';
import { config } from './config';
import { pool } from './db';
import { ApiError, asyncHandler, errorHandler } from './errors';
import { authRouter } from './routes/auth';
import { cartRouter } from './routes/cart';
import { ordersRouter } from './routes/orders';
import { paymentsRouter } from './routes/payments';
import { productsRouter } from './routes/products';

const app = express();
app.use(express.json());

app.get(
  '/health',
  asyncHandler(async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  })
);

app.use('/auth', authRouter);
app.use('/products', productsRouter);
app.use('/cart', cartRouter);
app.use('/orders', ordersRouter);
app.use('/payments', paymentsRouter);

app.use((_req, _res, next) => next(new ApiError(404, 'Маршрут не найден')));
app.use(errorHandler);

app.listen(config.port, () => {
  console.log(`Server listening on port ${config.port}`);
});
