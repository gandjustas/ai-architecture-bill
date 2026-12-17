import { Order } from '../../domain/order';
import { OrderRepository, CartRepository, CatalogGateway } from '../ports';
import { DomainError, ConflictError } from '../../../../shared/errors';
import { randomId } from '../../../../shared/ids';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';
/**
 * Use case: оформление заказа из корзины.
 * Проверяет доступность товаров, списывает остатки со склада и очищает корзину.
 */
export class Checkout {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      carts: CartRepository;
      catalog: CatalogGateway;
      events: EventPublisher;
    }
  ) {}

  async execute(userId: string): Promise<Order> {
    const cart = await this.deps.carts.findByUserId(userId);
    const items = cart.toItems();
    if (items.length === 0) {
      throw new DomainError('Корзина пуста — нечего оформлять');
    }

    // Валидация товаров через порт каталога.
    const products = await this.deps.catalog.getProducts(items.map((i) => i.productId));
    const byId = new Map(products.map((p) => [p.id, p]));
    for (const item of items) {
      const product = byId.get(item.productId);
      if (!product || !product.active) {
        throw new ConflictError(`Товар ${item.productId} недоступен`);
      }
      if (product.stock < item.quantity) {
        throw new ConflictError(
          `Недостаточно остатка товара «${product.name}»: запрошено ${item.quantity}, доступно ${product.stock}`
        );
      }
    }

    // В одном заказе нельзя смешивать товары в разных валютах.
    const currencies = new Set(items.map((item) => byId.get(item.productId)!.currency));
    if (currencies.size > 1) {
      throw new DomainError(
        `В одном заказе нельзя смешивать товары в разных валютах: ${Array.from(currencies).join(', ')}. Оформите отдельные заказы.`
      );
    }
    const currency = items.map((item) => byId.get(item.productId)!.currency)[0];

    // Списание остатков со склада.
    await this.deps.catalog.decreaseStock(items);

    // Снимок позиций заказа фиксирует название и цену на момент оформления.
    const orderItems = items.map((item) => {
      const product = byId.get(item.productId)!;
      return {
        productId: product.id,
        name: product.name,
        priceKopecks: product.priceKopecks,
        quantity: item.quantity,
      };
    });

    const order = Order.create(userId, orderItems, currency);
    order.assignId(randomId());
    await this.deps.orders.save(order);

    cart.clear();
    await this.deps.carts.save(cart);

    const event: DomainEvent = {
      type: 'orders.order_created',
      occurredAt: new Date(),
      payload: { orderId: order.id, userId, totalKopecks: order.totalKopecks, currency },
    };
    await this.deps.events.publish(event);

    return order;
  }
}
