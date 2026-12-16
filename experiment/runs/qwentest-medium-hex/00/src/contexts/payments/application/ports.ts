import { Payment } from '../domain/payment';

export interface PaymentRepository {
  create(payment: Payment): Promise<void>;
  listByOrder(orderId: string): Promise<Payment[]>;
}

export interface PaymentGateway {
  charge(input: { cardNumber: string; amountKopecks: number }): Promise<{ approved: boolean }>;
}

export interface OrderView {
  id: string;
  userId: string;
  status: string;
  totalKopecks: number;
}

/** Cross-context contract to the orders context. */
export interface OrdersPort {
  findOrder(orderId: string): Promise<OrderView | null>;
  markPaid(orderId: string): Promise<void>;
}
