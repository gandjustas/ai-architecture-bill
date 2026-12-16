import { Request, Response } from 'express';
import { ListProductsUseCase } from '../../../application/catalog/listProducts';
import { CreateProductUseCase } from '../../../application/catalog/createProduct';
import { AdjustStockUseCase } from '../../../application/catalog/adjustStock';
import { handle } from '../handle';

export class CatalogController {
  constructor(
    private readonly listProducts: ListProductsUseCase,
    private readonly createProduct: CreateProductUseCase,
    private readonly adjustStock: AdjustStockUseCase,
  ) {}

  list = handle(async (_req: Request, res: Response) => {
    const products = await this.listProducts.execute();
    res.json({ products });
  });

  create = handle(async (req: Request, res: Response) => {
    const body = req.body ?? {};
    const product = await this.createProduct.execute({
      name: body.name,
      description: body.description,
      priceKopecks: body.priceKopecks,
      currency: body.currency,
      stock: body.stock,
    });
    res.status(201).json({ product });
  });

  adjustStock = handle(async (req: Request, res: Response) => {
    const body = req.body ?? {};
    const product = await this.adjustStock.execute({ productId: req.params.id!, delta: body.delta });
    res.json({ product });
  });
}
