import type { Queryable } from '../../infrastructure/database';
import type { CancellationNotice, OrderNotifications } from '../ports';

export class PostgresNotificationStub implements OrderNotifications {
  constructor(private readonly db: Queryable) {}

  async sendCancellation(notice: CancellationNotice): Promise<void> {
    await this.db.query(
      'INSERT INTO order_cancellation_notifications (order_id, customer_id, refunded, reason) VALUES ($1, $2, $3, $4)',
      [notice.orderId, notice.customerId, notice.refunded, notice.reason],
    );
  }
}
