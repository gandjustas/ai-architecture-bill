import express from 'express';
import { requireAuth } from './middleware/auth';
import { notFoundHandler, errorHandler } from './middleware/errorHandler';
import { authRouter } from './modules/auth/auth.routes';
import { cartRouter } from './modules/cart/cart.routes';
import { notificationsRouter } from './modules/notifications/notifications.routes';
import { orderRouter } from './modules/orders/order.routes';
import { paypalRouter } from './modules/payments/paypal.routes';
import { paymentsRouter } from './modules/payments/payments.routes';
import { productRouter } from './modules/products/product.routes';
import { requireStaff } from './middleware/auth';

export const app = express();

app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRouter);
app.use('/api/products', productRouter);
app.use('/api/cart', requireAuth, cartRouter);
app.use('/api/orders', requireAuth, orderRouter);
// «Сайт PayPal» — публичный redirect-эндпоинт (секретом является токен в ссылке)
app.use('/api/paypal', paypalRouter);
// Платежи видят сотрудники; менеджеры и поддержка — без права возврата
app.use('/api/payments', requireAuth, requireStaff, paymentsRouter);
app.use('/api/notifications', requireAuth, notificationsRouter);

app.use(notFoundHandler);
app.use(errorHandler);
