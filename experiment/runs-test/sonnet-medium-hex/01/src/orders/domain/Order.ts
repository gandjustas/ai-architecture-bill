export type OrderStatus = 'pending' | 'paid' | 'cancelled';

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

/** Allowed lifecycle: pending -> paid | cancelled. Paid and cancelled are final. */
export function canCancel(o: Pick<Order, 'status'>): boolean {
  return o.status === 'pending';
}
export function canPay(o: Pick<Order, 'status'>): boolean {
  return o.status === 'pending';
}
