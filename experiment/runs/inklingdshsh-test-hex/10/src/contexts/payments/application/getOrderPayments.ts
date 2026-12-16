import { ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { Payment } from '../domain/payment.js';
import type { PaymentsRepository } from '../ports/paymentRepository.js';
import type { OrderService } from '../ports/orderService.js';
import { canViewAllPayments, sameRegion, type UserRole } from '../../users/domain/user.js';

export interface GetOrderPaymentsDeps {
  payments: PaymentsRepository;
  orders: OrderService;
}

export class GetOrderPayments {
  constructor(private readonly deps: GetOrderPaymentsDeps) {}

  async execute(orderId: string, userId: string, role: UserRole, viewerRegion: string | null = null): Promise<Payment[]> {
    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.userId === userId) {
      return this.deps.payments.findByOrderId(orderId);
    }
    if (!canViewAllPayments(role)) {
      throw new ForbiddenError('you can only view your own orders');
    }
    if (!sameRegion(order.deliveryRegion, viewerRegion)) {
      throw new ForbiddenError('you can only view payments for orders in your region');
    }
    return this.deps.payments.findByOrderId(orderId);
  }
}
