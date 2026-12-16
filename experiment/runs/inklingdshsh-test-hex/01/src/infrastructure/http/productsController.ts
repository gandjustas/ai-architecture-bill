import type { Request, Response } from 'express';
import type { ListProducts } from '../../contexts/catalog/application/listProducts.js';
import type { CreateProduct } from '../../contexts/catalog/application/createProduct.js';
import type { UpdateProduct } from '../../contexts/catalog/application/updateProduct.js';

export interface ProductsControllerDeps {
  listProducts: ListProducts;
  createProduct: CreateProduct;
  updateProduct: UpdateProduct;
}

export function createProductsController(deps: ProductsControllerDeps) {
  return {
    async list(_req: Request, res: Response): Promise<void> {
      const products = await deps.listProducts.execute();
      res.json({ products });
    },

    async create(req: Request, res: Response): Promise<void> {
      const product = await deps.createProduct.execute(req.body ?? {});
      res.status(201).json({ product });
    },

    async update(req: Request, res: Response): Promise<void> {
      const product = await deps.updateProduct.execute(String(req.params.id), req.body ?? {});
      res.json({ product });
    },
  };
}
