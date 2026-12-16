import { ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { Payment } from '../domain/payment.js';
import type { PaymentsRepository } from '../ports/paymentRepository.js';
import type { OrderService } from '../ports/orderService.js';
import { canViewAllPayments, type UserRole } from '../../users/domain/user.js';

export interface GetOrderPaymentsDeps {
  payments: PaymentsRepository;
  orders: OrderService;
}

export class GetOrderPayments {
  constructor(private readonly deps: GetOrderPaymentsDeps) {}

  async execute(orderId: string, userId: string, role: UserRole): Promise<Payment[]> {
    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (!canViewAllPayments(role) && order.userId !== userId) {
      throw new ForbiddenError('you can only view your own orders');
    }
    return this.deps.payments.findByOrderId(orderId);
  }
}
