import type { Database } from '../../../infrastructure/postgres.js';
import type { BuyerNotification, OrderNotificationReader, OrderNotificationSender } from '../application/ports.js';

export class PostgresNotificationStub implements OrderNotificationSender, OrderNotificationReader {
  constructor(private readonly database: Database) {}

  async sendCancellation(buyerId: string, notification: BuyerNotification): Promise<void> {
    await this.database.query(
      `INSERT INTO order_cancellation_notifications (order_id, buyer_id, message, created_at)
       VALUES ($1, $2, $3, $4)`,
      [notification.orderId, buyerId, notification.message, notification.createdAt],
    );
  }

  async listForBuyer(buyerId: string): Promise<BuyerNotification[]> {
    const result = await this.database.query<BuyerNotification>(
      `SELECT order_id AS "orderId", message, created_at AS "createdAt"
       FROM order_cancellation_notifications
       WHERE buyer_id = $1 ORDER BY created_at DESC, order_id DESC`,
      [buyerId],
    );
    return result.rows;
  }
}
