import { Router } from 'express';
import { asyncHandler, parseId } from '../utils/asyncHandler';
import { authenticate, requireRole, signToken } from '../middleware/auth';
import { createUser } from '../services/authService';
import {
  createProduct,
  updateProduct,
  deleteProduct,
  listProducts,
} from '../services/productService';
import { listOrders } from '../services/orderService';
import { badRequest } from '../errors';

export const adminRouter = Router();

adminRouter.use(authenticate, requireRole('admin'));

// Admin: list orders of the admin's own region.
adminRouter.get('/orders', asyncHandler(async (req, res) => {
  const limit = Math.min(Number(req.query.limit ?? 100) || 100, 500);
  const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status && !['pending', 'paid', 'delivered', 'cancelled'].includes(status)) {
    throw badRequest('status must be one of: pending, paid, delivered, cancelled');
  }
  const orders = await listOrders({ userId: null, region: req.user!.region }, limit, offset, status);
  res.json({ orders, count: orders.length });
}));

// Admin: full product catalog (also visible publicly, but convenient here).
adminRouter.get('/products', asyncHandler(async (req, res) => {
  const currency = typeof req.query.currency === 'string' ? req.query.currency : undefined;
  const products = await listProducts(undefined, currency);
  res.json({ products });
}));

// Admin: create a product.
adminRouter.post('/products', asyncHandler(async (req, res) => {
  const { name, description, price_kopecks, currency, stock } = req.body ?? {};
  const product = await createProduct({
    name,
    description: description ?? null,
    price_kopecks: Number(price_kopecks),
    currency,
    stock: stock === undefined ? undefined : Number(stock),
  });
  res.status(201).json({ product });
}));

// Admin: update a product (partial).
adminRouter.patch('/products/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const { name, description, price_kopecks, currency, stock } = req.body ?? {};
  const patch: any = {};
  if (name !== undefined) patch.name = name;
  if (description !== undefined) patch.description = description;
  if (price_kopecks !== undefined) patch.price_kopecks = Number(price_kopecks);
  if (currency !== undefined) patch.currency = currency;
  if (stock !== undefined) patch.stock = Number(stock);
  if (Object.keys(patch).length === 0) throw badRequest('No fields to update');
  const product = await updateProduct(id, patch);
  res.json({ product });
}));

// Admin: delete a product (fails with 409 if it is referenced by orders).
adminRouter.delete('/products/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  await deleteProduct(id);
  res.status(204).send();
}));

// Admin: create a user with any role. `region` is required — the new user is
// scoped to it (ops roles see/act on orders in that region only).
adminRouter.post('/users', asyncHandler(async (req, res) => {
  const { email, password, role, region } = req.body ?? {};
  if (role !== 'admin' && role !== 'manager' && role !== 'support' && role !== 'customer') {
    throw badRequest('role must be "admin", "manager", "support" or "customer"');
  }
  const user = await createUser({ email, password, role, region });
  const token = signToken({ id: user.id, email: user.email, role: user.role, region: user.region });
  res.status(201).json({ user, token });
}));
