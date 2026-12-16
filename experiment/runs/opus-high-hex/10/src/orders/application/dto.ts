import type { Currency } from '../../shared/domain/Currency';
import { Money } from '../../shared/domain/Money';
import type { Cart } from '../domain/Cart';
import type { DiscountKind } from '../domain/Discount';
import type { Order, OrderStatus } from '../domain/Order';
import type { CatalogGateway } from './ports';

/** Все суммы — в минимальных единицах валюты (копейки, центы). */
export interface OrderItemDto {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceMinor: number;
  readonly quantity: number;
  readonly lineTotalMinor: number;
  /** Сколько единиц уже возвращено (с возвратом денег). */
  readonly returnedQuantity: number;
}

export interface OrderReturnDto {
  readonly returnId: string;
  readonly items: readonly { readonly productId: string; readonly quantity: number }[];
  /** Возвращено покупателю с учётом скидки заказа. */
  readonly amountMinor: number;
  readonly reason: string;
  readonly returnedAt: string;
}

export interface OrderDiscountDto {
  /** large_order — заказ больше 5000 ₽ (100 $ / 100 €); promo_code — по промокоду. */
  readonly kind: DiscountKind;
  readonly percent: number;
  readonly amountMinor: number;
}

export interface OrderPaymentDto {
  readonly paymentId: string;
  readonly amountMinor: number;
  readonly paidAt: string;
}

export interface DeliveryAddressDto {
  readonly region: string;
  readonly city: string;
  readonly line: string;
  readonly postalCode: string | null;
}

export interface OrderDto {
  readonly id: string;
  readonly customerId: string;
  /** Адрес доставки, указанный при оформлении; null — у старого заказа адреса нет. */
  readonly deliveryAddress: DeliveryAddressDto | null;
  /** Регион доставки (из адреса): заказ видят и обрабатывают сотрудники этого региона. */
  readonly deliveryRegion: string | null;
  readonly status: OrderStatus;
  /** Валюта заказа: в ней все суммы заказа, оплата и возврат. */
  readonly currency: Currency;
  readonly items: readonly OrderItemDto[];
  /** Сумма «цена × количество» по позициям, до скидки. */
  readonly subtotalMinor: number;
  /** Применённая скидка; null — скидки нет. */
  readonly discount: OrderDiscountDto | null;
  /** Промокод, введённый при оформлении. */
  readonly promoCode: string | null;
  /** Сумма заказа после скидки: её оплачивают (можно частями) и возвращают. */
  readonly totalMinor: number;
  /** Оплачено успешными платежами. */
  readonly paidMinor: number;
  /** Осталось оплатить; 0 — заказ оплачен полностью. */
  readonly outstandingMinor: number;
  /** Засчитанные платежи (в том числе разными способами). */
  readonly payments: readonly OrderPaymentDto[];
  /** Минимальная сумма для оплаты (сравнивается с суммой после скидки) в валюте заказа (100 ₽ / 2 $ / 2 €). */
  readonly minimumPaymentMinor: number;
  /** false — заказ на слишком маленькую сумму оплатить нельзя (его можно только отменить). */
  readonly meetsMinimumPayment: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly paidAt: string | null;
  /** Признак «сборка начата»: время начала сборки; после него заказ отменить нельзя. */
  readonly assemblyStartedAt: string | null;
  readonly deliveredAt: string | null;
  readonly cancelledAt: string | null;
  /** Причина отмены, указанная отменяющим. */
  readonly cancellationReason: string | null;
  /** Сумма, возвращённая покупателю при отмене (всё полученное за вычетом возвратов позиций, в валюте заказа). */
  readonly refundMinor: number | null;
  /** Возвраты части позиций (без отмены заказа). */
  readonly returns: readonly OrderReturnDto[];
  /** Всего возвращено по возвратам позиций. */
  readonly refundedMinor: number;
}

export function toOrderDto(order: Order): OrderDto {
  return {
    id: order.id,
    customerId: order.customerId,
    deliveryAddress: order.deliveryAddress?.toData() ?? null,
    deliveryRegion: order.deliveryRegion,
    status: order.status,
    currency: order.currency,
    items: order.items.map((item) => ({
      productId: item.productId,
      productName: item.productName,
      unitPriceMinor: item.unitPrice.amountMinor,
      quantity: item.quantity,
      lineTotalMinor: item.lineTotal.amountMinor,
      returnedQuantity: order.returnedQuantityOf(item.productId),
    })),
    subtotalMinor: order.subtotal.amountMinor,
    discount: order.discount
      ? { kind: order.discount.kind, percent: order.discount.percent, amountMinor: order.discount.amount.amountMinor }
      : null,
    promoCode: order.promoCode,
    totalMinor: order.total.amountMinor,
    paidMinor: order.paidAmount.amountMinor,
    outstandingMinor: order.outstanding.amountMinor,
    payments: order.payments.map((p) => ({
      paymentId: p.paymentId,
      amountMinor: p.amountMinor,
      paidAt: p.paidAt.toISOString(),
    })),
    minimumPaymentMinor: order.minimumPayment.amountMinor,
    meetsMinimumPayment: order.meetsMinimumPayment(),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    assemblyStartedAt: order.assemblyStartedAt?.toISOString() ?? null,
    deliveredAt: order.deliveredAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    cancellationReason: order.cancellationReason,
    refundMinor: order.refundDue()?.amountMinor ?? null,
    returns: order.returns.map((r) => ({
      returnId: r.returnId,
      items: r.items.map((line) => ({ productId: line.productId, quantity: line.quantity })),
      amountMinor: r.amountMinor,
      reason: r.reason,
      returnedAt: r.returnedAt.toISOString(),
    })),
    refundedMinor: order.refundedAmount.amountMinor,
  };
}

export interface CartItemDto {
  readonly productId: string;
  readonly quantity: number;
  /** null, если товар больше не доступен в каталоге. */
  readonly productName: string | null;
  readonly unitPriceMinor: number | null;
  readonly currency: Currency | null;
  readonly lineTotalMinor: number | null;
  /** Хватает ли сейчас остатка на складе. */
  readonly inStock: boolean;
}

export interface CartTotalDto {
  readonly currency: Currency;
  readonly amountMinor: number;
}

export interface CartDto {
  readonly items: readonly CartItemDto[];
  /**
   * Ориентировочные суммы по текущим ценам, по одной на валюту; окончательная фиксируется в заказе.
   * Обычно здесь одна валюта. Несколько бывает, если администратор сменил валюту товара,
   * который уже лежит в корзине: такую корзину оформить нельзя, пока лишнее не убрано.
   */
  readonly totals: readonly CartTotalDto[];
  readonly mixedCurrencies: boolean;
}

export async function buildCartDto(cart: Cart, catalog: CatalogGateway): Promise<CartDto> {
  const lines = cart.items;
  const products = lines.length === 0 ? [] : await catalog.getProducts(lines.map((line) => line.productId));
  const byId = new Map(products.map((product) => [product.productId, product]));

  const totals = new Map<Currency, Money>();
  const items = lines.map((line): CartItemDto => {
    const product = byId.get(line.productId);
    if (!product) {
      return {
        ...line,
        productName: null,
        unitPriceMinor: null,
        currency: null,
        lineTotalMinor: null,
        inStock: false,
      };
    }
    const lineTotal = Money.of(product.priceMinor, product.currency).multiply(line.quantity);
    totals.set(product.currency, (totals.get(product.currency) ?? Money.zero(product.currency)).add(lineTotal));
    return {
      ...line,
      productName: product.name,
      unitPriceMinor: product.priceMinor,
      currency: product.currency,
      lineTotalMinor: lineTotal.amountMinor,
      inStock: product.stock >= line.quantity,
    };
  });
  return {
    items,
    totals: [...totals.values()].map((money) => ({ currency: money.currency, amountMinor: money.amountMinor })),
    mixedCurrencies: totals.size > 1,
  };
}
