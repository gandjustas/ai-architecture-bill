/**
 * Order aggregate of the "orders" bounded context.
 * Order items snapshot product name and price at the moment of checkout.
 */

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: string;
  name: string;
  priceCents: number;
  quantity: number;
}

export interface Order {
  id: string;
  userId: string;
  items: OrderItem[];
  totalCents: number;
  status: OrderStatus;
  createdAt: Date;
}

export function createOrder(userId: string, items: OrderItem[], id: string): Order {
  if (items.length === 0) {
    throw new Error('Cannot create an order without items');
  }
  const totalCents = items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
  return {
    id,
    userId,
    items,
    totalCents,
    status: 'pending',
    createdAt: new Date(),
  };
}