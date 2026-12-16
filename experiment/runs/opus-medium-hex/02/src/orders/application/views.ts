import { lineTotal, Order, OrderStatus } from '../domain/order';

export interface OrderLineView {
  productId: string;
  productName: string;
  unitPriceKopecks: number;
  quantity: number;
  lineTotalKopecks: number;
}

export interface OrderView {
  id: string;
  customerId: string;
  status: OrderStatus;
  totalKopecks: number;
  lines: OrderLineView[];
  paymentId: string | null;
  createdAt: string;
  paidAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
}

export function toOrderView(order: Order): OrderView {
  return {
    id: order.id,
    customerId: order.customerId,
    status: order.status,
    totalKopecks: order.total.kopecks,
    lines: order.lines.map((line) => ({
      productId: line.productId,
      productName: line.productName,
      unitPriceKopecks: line.unitPrice.kopecks,
      quantity: line.quantity,
      lineTotalKopecks: lineTotal(line).kopecks,
    })),
    paymentId: order.paymentId,
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    deliveredAt: order.deliveredAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
  };
}

export interface CartLineView {
  productId: string;
  name: string | null;
  unitPriceKopecks: number | null;
  quantity: number;
  lineTotalKopecks: number | null;
  available: boolean;
}

export interface CartView {
  items: CartLineView[];
  totalKopecks: number;
}
