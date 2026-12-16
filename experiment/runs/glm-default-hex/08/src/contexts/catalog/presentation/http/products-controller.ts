import { Request, Response } from 'express';
import { intQuery, optionalString, requireCurrency, requireInt, requireString, requireUuidParam } from '../../../../shared/presentation/http/validate';
import { CreateProduct, GetProduct, ListProducts } from '../../application/use-cases/products';

export class ProductsController {
  constructor(
    private readonly createProduct: CreateProduct,
    private readonly listProducts: ListProducts,
    private readonly getProduct: GetProduct,
  ) {}

  create = async (req: Request, res: Response): Promise<void> => {
    const body = req.body as Record<string, unknown>;
    const product = await this.createProduct.execute({
      title: requireString(body, 'title', { min: 1, max: 200 }),
      description: optionalString(body, 'description', { max: 2000 }) ?? '',
      priceMinor: requireInt(body, 'priceMinor', { min: 0 }),
      currency: requireCurrency(body),
      stock: requireInt(body, 'stock', { min: 0 }),
    });
    res.status(201).json(product);
  };

  list = async (req: Request, res: Response): Promise<void> => {
    const products = await this.listProducts.execute({
      limit: intQuery(req, 'limit', { fallback: 50, min: 1, max: 100 }),
      offset: intQuery(req, 'offset', { fallback: 0, min: 0, max: 1_000_000 }),
    });
    res.status(200).json(products);
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const product = await this.getProduct.execute(requireUuidParam(req, 'id'));
    res.status(200).json(product);
  };
}
