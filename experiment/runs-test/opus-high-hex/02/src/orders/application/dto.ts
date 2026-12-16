import type { Order, OrderStatus } from '../domain/Order';

export interface OrderDto {
  id: string;
  customerId: string;
  status: OrderStatus;
  items: { productId: string; productName: string; unitPriceKopecks: number; quantity: number; lineTotalKopecks: number }[];
  totalKopecks: number;
  paymentId: string | null;
  /** Возврат денег, если отменён оплаченный заказ. */
  refundId: string | null;
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
}

export function toOrderDto(o: Order): OrderDto {
  return {
    id: o.id,
    customerId: o.customerId,
    status: o.status,
    items: o.lines.map((l) => ({ ...l, lineTotalKopecks: l.unitPriceKopecks * l.quantity })),
    totalKopecks: o.totalKopecks,
    paymentId: o.paymentId,
    refundId: o.refundId,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    deliveredAt: o.deliveredAt?.toISOString() ?? null,
    cancelledAt: o.cancelledAt?.toISOString() ?? null,
  };
}

export interface CartDto {
  items: { productId: string; productName: string | null; unitPriceKopecks: number | null; quantity: number; lineTotalKopecks: number | null; available: boolean }[];
  totalKopecks: number;
}
