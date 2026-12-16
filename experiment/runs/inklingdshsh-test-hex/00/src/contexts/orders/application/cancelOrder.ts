import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { TransactionManager } from '../../../shared/transaction.js';
import type { StockService } from '../../catalog/ports/productRepository.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { UserRole } from '../../users/domain/user.js';
import type { Order as OrderType } from '../domain/order.js';

export interface CancelOrderDeps {
  orders: OrdersRepository;
  stock: StockService;
  transactionManager: TransactionManager;
}

/** Cancels an unpaid order and returns the reserved stock to the catalog. */
export class CancelOrder {
  constructor(private readonly deps: CancelOrderDeps) {}

  async execute(orderId: string, userId: string, role: UserRole): Promise<OrderType> {
    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (role !== 'admin' && order.userId !== userId) {
      throw new ForbiddenError('you can only cancel your own orders');
    }
    if (order.status !== 'pending_payment') {
      throw new ConflictError(`order is ${order.status} and cannot be cancelled`);
    }

    return this.deps.transactionManager.withTransaction(async (tx) => {
      for (const item of order.items) {
        await this.deps.stock.incrementStock(item.productId, item.quantity, tx);
      }
      return this.deps.orders.updateStatus(
        order.id,
        'cancelled',
        { cancelledAt: new Date() },
        tx,
      );
    });
  }
}
