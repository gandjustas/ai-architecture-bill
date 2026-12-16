import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError } from '../../../shared/errors';
import { Actor } from '../../users/domain/user';
import { Order, OrderItem } from '../domain/order';
import { CartRepository, CatalogGateway, OrderRepository } from '../domain/ports';

/**
 * Use case: turn the cart into a pending order.
 * Stock is reserved atomically; the order stores a price snapshot and the
 * discount (resolved from the optional promo code and the subtotal); the cart
 * is cleared. If persisting the order fails, reserved stock is released back.
 */
export class CheckoutCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
    private readonly orders: OrderRepository,
  ) {}

  async execute(
    actor: Actor,
    input: { promoCode?: unknown; deliveryAddress?: unknown } = {},
  ): Promise<Order> {
    const lines = await this.carts.getLines(actor.userId);
    if (lines.length === 0) {
      throw new ConflictError('cart is empty');
    }

    const items: OrderItem[] = [];
    for (const line of lines) {
      const product = await this.catalog.getProduct(line.productId);
      if (!product) {
        throw new NotFoundError(`product ${line.productId} is no longer available`);
      }
      items.push({
        productId: product.id,
        title: product.title,
        unitPriceMinorUnits: product.priceMinorUnits,
        currency: product.currency,
        quantity: line.quantity,
      });
    }

    const order = Order.place(randomUUID(), actor.userId, items, {
      promoCode: input.promoCode,
      deliveryAddress: input.deliveryAddress,
    });

    const reserved = await this.catalog.reserveStock(lines);
    if (!reserved) {
      throw new ConflictError('insufficient stock');
    }

    try {
      await this.orders.save(order);
    } catch (error) {
      await this.catalog.releaseStock(lines);
      throw error;
    }

    await this.carts.saveLines(actor.userId, []);
    return order;
  }
}
