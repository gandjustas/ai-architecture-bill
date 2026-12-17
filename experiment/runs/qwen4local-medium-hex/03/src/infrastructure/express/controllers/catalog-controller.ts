import { Request, Response } from 'express';
import { ListProducts } from '../../../contexts/catalog/application/use-cases/list-products';
import { GetProduct } from '../../../contexts/catalog/application/use-cases/get-product';
import { CreateProduct } from '../../../contexts/catalog/application/use-cases/create-product';
import { AdjustStock } from '../../../contexts/catalog/application/use-cases/adjust-stock';
import { Product } from '../../../contexts/catalog/domain/product';
import { Currency } from '../../../shared/currency';

/** HTTP-контроллер catalog. Только вызовы use cases. */

function productDto(product: Product) {
  return {
    id: product.id,
    name: product.name,
    description: product.description,
    priceKopecks: product.priceKopecks,
    currency: product.currency,
    stock: product.stock,
    active: product.active,
    createdAt: product.createdAt,
  };
}

export interface CatalogControllerDeps {
  listProducts: ListProducts;
  getProduct: GetProduct;
  createProduct: CreateProduct;
  adjustStock: AdjustStock;
}

export function createCatalogController(deps: CatalogControllerDeps) {
  return {
    async list(_req: Request, res: Response): Promise<void> {
      const products = await deps.listProducts.execute();
      res.json({ products: products.map(productDto) });
    },

    async get(req: Request, res: Response): Promise<void> {
      const product = await deps.getProduct.execute(req.params.id);
      res.json({ product: productDto(product) });
    },

    async create(req: Request, res: Response): Promise<void> {
      const { name, priceKopecks, stock, description, currency } = req.body ?? {};
      const product = await deps.createProduct.execute({
        name,
        priceKopecks: Number(priceKopecks),
        stock: Number(stock),
        description,
        currency: currency as Currency | undefined,
      });
      res.status(201).json({ product: productDto(product) });
    },

    async adjustStock(req: Request, res: Response): Promise<void> {
      const { delta } = req.body ?? {};
      const product = await deps.adjustStock.execute({
        productId: req.params.id,
        delta: Number(delta),
      });
      res.json({ product: productDto(product) });
    },
  };
}
