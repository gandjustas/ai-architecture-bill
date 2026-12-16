import { NotFoundError } from '../../../shared/errors';
import { Currency } from '../../../shared/money';
import { Actor } from '../../users/domain/user';
import { CartRepository, CatalogGateway } from '../domain/ports';

export interface CartItemView {
  productId: string;
  title: string;
  currency: Currency;
  unitPriceMinorUnits: number;
  quantity: number;
  lineTotalMinorUnits: number;
}

export interface CurrencyTotal {
  currency: Currency;
  amountMinorUnits: number;
}

export interface CartView {
  items: CartItemView[];
  /**
   * Totals grouped per currency: a cart may hold items in different
   * currencies (only an order must be single-currency), so there is no
   * single total across currencies.
   */
  totals: CurrencyTotal[];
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
        currency: product.currency,
        unitPriceMinorUnits: product.priceMinorUnits,
        quantity: line.quantity,
        lineTotalMinorUnits: product.priceMinorUnits * line.quantity,
      });
    }
    const totals = new Map<Currency, number>();
    for (const item of items) {
      totals.set(item.currency, (totals.get(item.currency) ?? 0) + item.lineTotalMinorUnits);
    }
    return {
      items,
      totals: [...totals.entries()]
        .map(([currency, amountMinorUnits]) => ({ currency, amountMinorUnits }))
        .sort((a, b) => a.currency.localeCompare(b.currency)),
    };
  }
}
