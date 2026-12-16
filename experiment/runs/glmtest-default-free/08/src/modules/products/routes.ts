import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireAuth } from '../../middleware/auth';
import { parse, parseId } from '../../middleware/validate';
import { createProduct, getProduct, listProducts, updateProduct } from './service';

const currencySchema = z.enum(['RUB', 'USD', 'EUR']);

const createSchema = z.object({
  name: z.string().trim().min(1, 'name is required'),
  price: z
    .number()
    .int('price must be an integer number of minor currency units')
    .min(1, 'price must be a positive number of minor currency units'),
  currency: currencySchema.optional().default('RUB'),
  stock: z
    .number()
    .int('stock must be an integer')
    .min(0, 'stock cannot be negative')
    .optional()
    .default(0),
});

const updateSchema = z
  .object({
    name: z.string().trim().min(1, 'name cannot be empty').optional(),
    price: z
      .number()
      .int('price must be an integer number of minor currency units')
      .min(1, 'price must be a positive number of minor currency units')
      .optional(),
    currency: currencySchema.optional(),
    stock: z.number().int('stock must be an integer').min(0, 'stock cannot be negative').optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: 'Provide at least one field to update: name, price, currency or stock',
  });

export const productRouter = Router();

productRouter.get('/', async (_req, res) => {
  const products = await listProducts();
  res.status(200).json(products);
});

productRouter.get('/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const product = await getProduct(id);
  res.status(200).json(product);
});

productRouter.post('/', requireAuth, requireAdmin, async (req, res) => {
  const body = parse(createSchema, req.body);
  const product = await createProduct(body.name, body.price, body.stock, body.currency);
  res.status(201).json(product);
});

productRouter.patch('/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = parseId(req.params.id);
  const body = parse(updateSchema, req.body);
  const product = await updateProduct(id, body);
  res.status(200).json(product);
});
