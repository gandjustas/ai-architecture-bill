import { Router } from 'express';
import { asyncHandler } from '../../lib/asyncHandler';
import { HttpError } from '../../lib/errors';
import { parseCurrency } from '../../lib/currency';
import { getInteger, getString, parseId, parseQueryInt, requireBody } from '../../lib/validate';
import { requireAdmin, requireAuth } from '../../middleware/auth';
import { createProduct, getProduct, listProducts, updateProduct } from './product.service';

export const productRouter = Router();

// Каталог доступен всем без авторизации
productRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
    const currency =
      req.query.currency === undefined
        ? undefined
        : parseCurrency(req.query.currency, 'currency');
    const limit = parseQueryInt(req.query.limit, 'limit', { min: 1, max: 100, default: 20 });
    const offset = parseQueryInt(req.query.offset, 'offset', { min: 0, default: 0 });
    res.json(
      await listProducts({ search: search || undefined, currency, limit, offset }),
    );
  }),
);

productRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json(await getProduct(parseId(req.params.id, 'id товара')));
  }),
);

// Администрирование каталога
productRouter.post(
  '/',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = requireBody(req.body);
    const name = getString(body, 'name', { min: 1, max: 200 });
    const currency = parseCurrency(body.currency, 'currency');
    const priceMinor = getInteger(body, 'priceMinor', { min: 0 });
    const stock = getInteger(body, 'stock', { min: 0 });
    const description =
      body.description === undefined || body.description === null
        ? null
        : getString(body, 'description', { max: 2000 });

    res.status(201).json(await createProduct({ name, description, currency, priceMinor, stock }));
  }),
);

productRouter.patch(
  '/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = requireBody(req.body);
    const patch: Parameters<typeof updateProduct>[1] = {};
    if (body.name !== undefined) patch.name = getString(body, 'name', { min: 1, max: 200 });
    if (body.description !== undefined) {
      patch.description =
        body.description === null
          ? null
          : getString(body, 'description', { max: 2000 });
    }
    if (body.currency !== undefined) {
      patch.currency = parseCurrency(body.currency, 'currency');
    }
    if (body.priceMinor !== undefined) {
      patch.priceMinor = getInteger(body, 'priceMinor', { min: 0 });
    }
    if (body.stock !== undefined) {
      patch.stock = getInteger(body, 'stock', { min: 0 });
    }
    if (Object.keys(patch).length === 0) {
      throw new HttpError(400, 'Не передано ни одного поля для обновления');
    }
    res.json(await updateProduct(parseId(req.params.id, 'id товара'), patch));
  }),
);
