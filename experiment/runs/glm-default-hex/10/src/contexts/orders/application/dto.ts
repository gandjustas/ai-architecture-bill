import { Currency, MinorUnits } from '../../../shared/domain/money';
import { Order, OrderStatus } from '../../domain/order';

export interface OrderItemDto {
  productId: string;
  title: string;
  unitPriceMinor: MinorUnits;
  quantity: number;
  refundedQuantity: number;
  subtotalMinor: MinorUnits;
}

export interface OrderDto {
  id: string;
  userId: string;
  status: OrderStatus;
  currency: Currency;
  deliveryRegion: string;
  deliveryAddress: string;
  totalMinor: MinorUnits;
  discountMinor: MinorUnits;
  refundedMinor: MinorUnits;
  promoCode: string | null;
  packingStarted: boolean;
  cancellationReason: string | null;
  items: OrderItemDto[];
  createdAt: string;
}

export function toOrderDto(order: Order): OrderDto {
  return {
    id: order.id,
    userId: order.userId,
    status: order.status,
    currency: order.currency,
    deliveryRegion: order.deliveryRegion,
    deliveryAddress: order.deliveryAddress.details,
    totalMinor: order.totalMinor,
    discountMinor: order.discountMinor,
    refundedMinor: order.refundedMinor,
    promoCode: order.promoCode,
    packingStarted: order.packingStarted,
    cancellationReason: order.cancellationReason,
    items: order.items.map((item) => ({
      productId: item.productId,
      title: item.title,
      unitPriceMinor: item.unitPriceMinor,
      quantity: item.quantity,
      refundedQuantity: item.refundedQuantity,
      subtotalMinor: item.subtotalMinor,
    })),
    createdAt: order.createdAt.toISOString(),
  };
}

export interface CartItemDto {
  productId: string;
  title: string;
  unitPriceMinor: MinorUnits;
  currency: Currency;
  availableStock: number;
  quantity: number;
  subtotalMinor: MinorUnits;
}

export interface CartDto {
  items: CartItemDto[];
  /** Single currency of the cart contents, or null if currencies are mixed/empty. */
  currency: Currency | null;
  /** Total in `currency`; null when currencies are mixed or the cart is empty. */
  totalMinor: MinorUnits | null;
}
