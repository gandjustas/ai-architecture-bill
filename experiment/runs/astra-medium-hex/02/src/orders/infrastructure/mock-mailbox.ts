import { PoolClient } from 'pg';
import { BuyerNotifications } from '../application';

export class MockMailbox implements BuyerNotifications {
  constructor(private db: PoolClient) {}

  async cancelled(buyerId: string, orderId: string, refundedKopecks: number | null) {
    let message = 'Ваш заказ ' + orderId + ' отменён.';
    if (refundedKopecks !== null) message += ' Сумма возврата — ' + refundedKopecks + ' коп.';
    await this.db.query('INSERT INTO mock_messages(buyer_id, order_id, message) VALUES ($1,$2,$3)',
      [buyerId, orderId, message]);
  }
}
