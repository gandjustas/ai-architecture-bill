import { Money } from '../../shared/domain/Money';
import type { Cart } from '../domain/Cart';
import type { Order, OrderStatus } from '../domain/Order';
import type { CatalogGateway } from './ports';

export interface OrderItemDto {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: number;
  readonly quantity: number;
  readonly lineTotalKopecks: number;
}

export interface OrderDto {
  readonly id: string;
  readonly customerId: string;
  readonly status: OrderStatus;
  readonly items: readonly OrderItemDto[];
  readonly totalKopecks: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly paidAt: string | null;
  readonly deliveredAt: string | null;
  readonly cancelledAt: string | null;
  /** Сумма, возвращённая покупателю при отмене оплаченного заказа. */
  readonly refundKopecks: number | null;
}

export function toOrderDto(order: Order): OrderDto {
  return {
    id: order.id,
    customerId: order.customerId,
    status: order.status,
    items: order.items.map((item) => ({
      productId: item.productId,
      productName: item.productName,
      unitPriceKopecks: item.unitPrice.kopecks,
      quantity: item.quantity,
      lineTotalKopecks: item.lineTotal.kopecks,
    })),
    totalKopecks: order.total.kopecks,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    deliveredAt: order.deliveredAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    refundKopecks: order.refundDue()?.kopecks ?? null,
  };
}

export interface CartItemDto {
  readonly productId: string;
  readonly quantity: number;
  /** null, если товар больше не доступен в каталоге. */
  readonly productName: string | null;
  readonly unitPriceKopecks: number | null;
  readonly lineTotalKopecks: number | null;
  /** Хватает ли сейчас остатка на складе. */
  readonly inStock: boolean;
}

export interface CartDto {
  readonly items: readonly CartItemDto[];
  /** Ориентировочная сумма по текущим ценам; окончательная фиксируется в заказе. */
  readonly totalKopecks: number;
}

export async function buildCartDto(cart: Cart, catalog: CatalogGateway): Promise<CartDto> {
  const lines = cart.items;
  const products = lines.length === 0 ? [] : await catalog.getProducts(lines.map((line) => line.productId));
  const byId = new Map(products.map((product) => [product.productId, product]));

  let total = Money.zero();
  const items = lines.map((line): CartItemDto => {
    const product = byId.get(line.productId);
    if (!product) {
      return { ...line, productName: null, unitPriceKopecks: null, lineTotalKopecks: null, inStock: false };
    }
    const lineTotal = Money.ofKopecks(product.priceKopecks).multiply(line.quantity);
    total = total.add(lineTotal);
    return {
      ...line,
      productName: product.name,
      unitPriceKopecks: product.priceKopecks,
      lineTotalKopecks: lineTotal.kopecks,
      inStock: product.stock >= line.quantity,
    };
  });
  return { items, totalKopecks: total.kopecks };
}
