import { randomUUID } from 'node:crypto';
import { NotFoundError, ValidationError } from '../../../../shared/domain/errors';
import {
  assertValidOrderItems,
  DeliveryAddress,
  Order,
  OrderItem,
  singleCurrencyOf,
  totalOf,
} from '../../domain/order';
import { calculateDiscountKopecks } from '../../domain/discount';
import { CartRepository } from '../ports/cart-repository';
import { CatalogPort } from '../ports/catalog-port';
import { OrderRepository } from '../ports/order-repository';

export class Checkout {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogPort
  ) {}

  async execute(input: {
    userId: string;
    promoCode: string | null;
    deliveryAddress: DeliveryAddress;
  }): Promise<Order> {
    const cart = await this.carts.get(input.userId);
    if (cart.items.length === 0) {
      throw new ValidationError('Cart is empty');
    }

    const products = await this.catalog.getProductsInfo(cart.items.map((item) => item.productId));
    const byId = new Map(products.map((p) => [p.id, p] as const));
    const items: OrderItem[] = cart.items.map((item) => {
      const product = byId.get(item.productId);
      if (!product) {
        throw new NotFoundError(`Product ${item.productId} no longer exists`);
      }
      return {
        productId: product.id,
        productName: product.name,
        priceKopecks: product.priceKopecks,
        quantity: item.quantity,
      };
    });
    assertValidOrderItems(items);
    const currency = singleCurrencyOf(products.map((p) => p.currency));

    const stockItems = items.map((i) => ({ productId: i.productId, quantity: i.quantity }));
    await this.catalog.reserveStock(stockItems);

    const subtotalKopecks = totalOf(items);
    const discountKopecks = calculateDiscountKopecks(subtotalKopecks, currency, input.promoCode);
    const order: Order = {
      id: randomUUID(),
      userId: input.userId,
      items,
      deliveryAddress: input.deliveryAddress,
      subtotalKopecks,
      discountKopecks,
      promoCode: input.promoCode,
      totalKopecks: subtotalKopecks - discountKopecks,
      currency,
      status: 'pending_payment',
      assemblyStarted: false,
      createdAt: new Date(),
    };
    try {
      await this.orders.add(order);
    } catch (err) {
      await this.catalog.releaseStock(stockItems);
      throw err;
    }

    await this.carts.clear(input.userId);
    return order;
  }
}
