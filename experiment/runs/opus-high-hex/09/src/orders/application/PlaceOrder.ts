import type { Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { ORDER_PLACED, type OrderPlaced } from '../contracts/events';
import { DeliveryAddress } from '../domain/DeliveryAddress';
import { EmptyCartError } from '../domain/errors';
import { Order } from '../domain/Order';
import { PromoCode } from '../domain/PromoCode';
import type { CartRepository, OrderRepository } from '../domain/repositories';
import { toOrderDto, type OrderDto } from './dto';
import type { CatalogGateway } from './ports';

export interface PlaceOrderInput {
  /** Адрес доставки; регион из него определяет, сотрудники какого региона обрабатывают заказ. */
  readonly deliveryAddress: { region: string; city: string; line: string; postalCode?: string | null };
  readonly promoCode?: string | null;
}

/**
 * Оформление заказа из корзины. В одной транзакции:
 * списать остатки (с фиксацией цен) -> создать заказ -> очистить корзину -> опубликовать событие.
 * Если в корзине товары в разных валютах, Order.place отклонит заказ и транзакция откатит списание.
 * Покупатель указывает адрес доставки и может ввести промокод; скидку выбирает Order.place,
 * сумма заказа — уже после скидки.
 */
export class PlaceOrder {
  constructor(
    private readonly carts: CartRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, input: PlaceOrderInput): Promise<OrderDto> {
    // Некорректный адрес и неизвестный промокод отклоняются до списания остатков.
    const deliveryAddress = DeliveryAddress.create(input.deliveryAddress);
    const promoCode = PromoCode.parse(input.promoCode);
    return this.tx.runInTransaction(async () => {
      const cart = await this.carts.get(principal.userId);
      if (cart.isEmpty()) throw new EmptyCartError();

      const reserved = await this.catalog.reserve(cart.items);
      const now = this.clock.now();
      const order = Order.place({
        id: this.ids.newId(),
        customerId: principal.userId,
        deliveryAddress,
        items: reserved.map((line) => ({
          productId: line.productId,
          productName: line.name,
          unitPriceMinor: line.unitPriceMinor,
          currency: line.currency,
          quantity: line.quantity,
        })),
        promoCode,
        now,
      });
      await this.orders.add(order);

      cart.clear();
      await this.carts.save(cart);

      const event: OrderPlaced = {
        type: ORDER_PLACED,
        occurredAt: now,
        orderId: order.id,
        customerId: order.customerId,
        deliveryRegion: deliveryAddress.region,
        subtotalMinor: order.subtotal.amountMinor,
        discountMinor: order.discount?.amount.amountMinor ?? 0,
        totalMinor: order.total.amountMinor,
        currency: order.currency,
        items: order.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
      };
      await this.events.publish(event);
      return toOrderDto(order);
    });
  }
}
