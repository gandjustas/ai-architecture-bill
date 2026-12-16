import { randomUUID } from 'crypto';
import { createOrder, Order, OrderItem } from '../../domain/orders/order';
import { CartRepository } from '../../domain/orders/cartRepository';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { ValidationError } from '../../domain/shared/errors';
import { Currency } from '../../domain/shared/currency';
import { requireRegion } from '../../domain/shared/region';
import { CatalogQueries } from './ports/catalogQueries';
import { StockManager } from './ports/stockManager';

export interface CheckoutOrderCommand {
  readonly userId: string;
  /** Optional promo code entered by the customer (e.g. SALE20). */
  readonly promoCode?: string;
  /** Delivery address — required; its region drives region-scoped access. */
  readonly deliveryAddress: { region: string; street?: string | null };
}

/**
 * Creates an order in `pending_payment` status from the user's cart.
 * All items must be denominated in the same currency.
 * Stock is reserved via the catalog context's StockManager port;
 * if any reservation fails, the cart is left untouched and no order is saved.
 */
export class CheckoutOrderUseCase {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogQueries,
    private readonly stock: StockManager,
  ) {}

  async execute(command: CheckoutOrderCommand): Promise<Order> {
    if (!command.userId) throw new ValidationError('userId is required');
    if (!command.deliveryAddress) throw new ValidationError('deliveryAddress is required');
    const deliveryRegion = requireRegion(command.deliveryAddress.region, 'Delivery region');
    const deliveryStreet = command.deliveryAddress.street;
    if (deliveryStreet != null && typeof deliveryStreet !== 'string') {
      throw new ValidationError('Delivery street must be a string');
    }

    const cartItems = await this.carts.findByUserId(command.userId);
    if (cartItems.length === 0) throw new ValidationError('Cart is empty');

    // Resolve products and validate stock before reserving anything.
    const resolved: { productId: string; name: string; unitPriceKopecks: number; currency: Currency; quantity: number }[] = [];
    for (const item of cartItems) {
      const product = await this.catalog.getProduct(item.productId);
      if (!product) throw new ValidationError(`Product ${item.productId} no longer exists`);
      if (product.stock < item.quantity) {
        throw new ValidationError(`Insufficient stock for ${product.name}: available ${product.stock}`);
      }
      resolved.push({
        productId: product.id,
        name: product.name,
        unitPriceKopecks: product.priceKopecks,
        currency: product.currency,
        quantity: item.quantity,
      });
    }

    // One order — one currency.
    const currencies = new Set(resolved.map((line) => line.currency));
    if (currencies.size > 1) {
      throw new ValidationError('Cart contains products in different currencies — check out them one at a time');
    }

    // Reserve stock for every line. If one reservation fails, roll back the
    // earlier reservations (compensating action) and propagate the error.
    const reserved: { productId: string; quantity: number }[] = [];
    try {
      for (const line of resolved) {
        await this.stock.decrement(line.productId, line.quantity);
        reserved.push({ productId: line.productId, quantity: line.quantity });
      }
    } catch (err) {
      for (const line of reserved) {
        await this.stock.increment(line.productId, line.quantity).catch(() => undefined); // best-effort compensation
      }
      throw err;
    }

    const orderId = randomUUID();
    const items: OrderItem[] = resolved.map((line) => ({
      id: randomUUID(),
      orderId,
      productId: line.productId,
      productName: line.name,
      unitPriceKopecks: line.unitPriceKopecks,
      quantity: line.quantity,
      currency: line.currency,
    }));

    const order = createOrder({
      id: orderId,
      userId: command.userId,
      items,
      promoCode: command.promoCode,
      deliveryAddress: { region: deliveryRegion, street: deliveryStreet },
    });
    const saved = await this.orders.save(order);
    await this.carts.clear(command.userId);
    return saved;
  }
}
