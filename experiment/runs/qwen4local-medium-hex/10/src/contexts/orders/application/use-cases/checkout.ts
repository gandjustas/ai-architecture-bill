import { Order } from '../../domain/order';
import { PROMO_CODE_SALE20 } from '../../domain/order';
import { OrderRepository, CartRepository, CatalogGateway } from '../ports';
import { DomainError, ConflictError, ValidationError } from '../../../../shared/errors';
import { randomId } from '../../../../shared/ids';
import { normalizeRegion } from '../../../../shared/region';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

/** Адрес доставки покупателя при оформлении заказа. */
export interface DeliveryAddress {
  /** Регион доставки — из него берётся регион заказа. */
  region: string;
  city?: string;
  line?: string;
}

/**
 * Use case: оформление заказа из корзины.
 * Проверяет доступность товаров и единство валют, списывает остатки со склада
 * и очищает корзину. Покупатель может указать промокод (например, SALE20);
 * скидка считается в домене заказа.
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

  async execute(userId: string, promoCode?: string, address?: DeliveryAddress): Promise<Order> {
    // Регион доставки обязателен: из адреса покупателя определяется регион заказа.
    const deliveryRegion = normalizeRegion(address?.region);
    if (!deliveryRegion) {
      throw new ValidationError('Укажите адрес доставки с корректным полем region');
    }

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

    // Промокод: допустим только известный (SALE20); иначе — ошибка оформления.
    const promoRaw = String(promoCode ?? '').trim().toUpperCase();
    let promo: string | null = null;
    if (promoRaw) {
      if (promoRaw !== PROMO_CODE_SALE20) {
        throw new DomainError(`Промокод «${promoRaw}» не найден или недействителен`);
      }
      promo = promoRaw;
    }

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

    const order = Order.create(userId, orderItems, currency, deliveryRegion, promo);
    order.assignId(randomId());
    await this.deps.orders.save(order);

    cart.clear();
    await this.deps.carts.save(cart);

    const event: DomainEvent = {
      type: 'orders.order_created',
      occurredAt: new Date(),
      payload: {
        orderId: order.id,
        userId,
        deliveryRegion,
        subtotalKopecks: order.subtotalKopecks,
        discountKopecks: order.discountKopecks,
        totalKopecks: order.totalKopecks,
        currency,
        promoCode: order.promoCode,
      },
    };
    await this.deps.events.publish(event);

    return order;
  }
}
