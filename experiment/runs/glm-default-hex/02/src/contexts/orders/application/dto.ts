import { Kopecks } from '../../../shared/domain/money';
import { Order, OrderStatus } from '../../domain/order';

export interface OrderItemDto {
  productId: string;
  title: string;
  unitPriceKopecks: Kopecks;
  quantity: number;
  subtotalKopecks: Kopecks;
}

export interface OrderDto {
  id: string;
  userId: string;
  status: OrderStatus;
  totalKopecks: Kopecks;
  items: OrderItemDto[];
  createdAt: string;
}

export function toOrderDto(order: Order): OrderDto {
  return {
    id: order.id,
    userId: order.userId,
    status: order.status,
    totalKopecks: order.totalKopecks,
    items: order.items.map((item) => ({
      productId: item.productId,
      title: item.title,
      unitPriceKopecks: item.unitPriceKopecks,
      quantity: item.quantity,
      subtotalKopecks: item.subtotalKopecks,
    })),
    createdAt: order.createdAt.toISOString(),
  };
}

export interface CartItemDto {
  productId: string;
  title: string;
  unitPriceKopecks: Kopecks;
  availableStock: number;
  quantity: number;
  subtotalKopecks: Kopecks;
}

export interface CartDto {
  items: CartItemDto[];
  totalKopecks: Kopecks;
}
