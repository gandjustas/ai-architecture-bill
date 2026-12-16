import { NotFoundError } from '../../../shared/errors';
import { Actor } from '../../users/domain/user';
import { CartRepository, CatalogGateway } from '../domain/ports';

export interface CartItemView {
  productId: string;
  title: string;
  unitPriceKopecks: number;
  quantity: number;
  lineTotalKopecks: number;
}

export interface CartView {
  items: CartItemView[];
  totalKopecks: number;
}

/** Use case: view the customer's cart with current catalog prices. */
export class GetCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(actor: Actor): Promise<CartView> {
    const lines = await this.carts.getLines(actor.userId);
    const items: CartItemView[] = [];
    for (const line of lines) {
      const product = await this.catalog.getProduct(line.productId);
      if (!product) {
        throw new NotFoundError(`product ${line.productId} is no longer available`);
      }
      items.push({
        productId: product.id,
        title: product.title,
        unitPriceKopecks: product.priceKopecks,
        quantity: line.quantity,
        lineTotalKopecks: product.priceKopecks * line.quantity,
      });
    }
    return {
      items,
      totalKopecks: items.reduce((sum, item) => sum + item.lineTotalKopecks, 0),
    };
  }
}
