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
  status: OrderStatus;
  totalCents: number;
  items: OrderItem[];
  createdAt: Date;
}

export interface CartItem { productId: string; quantity: number }

export function totalOf(items: OrderItem[]): number {
  return items.reduce((s, i) => s + i.priceCents * i.quantity, 0);
}

/** Lifecycle: pending -> paid -> delivered; pending|paid -> cancelled. Delivered and cancelled are final. */
export function canCancel(o: Pick<Order, 'status'>): boolean {
  return o.status === 'pending' || o.status === 'paid';
}
export function canDeliver(o: Pick<Order, 'status'>): boolean {
  return o.status === 'paid';
}
export function canPay(o: Pick<Order, 'status'>): boolean {
  return o.status === 'pending';
}
