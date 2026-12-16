import { PoolClient } from 'pg';
import { Money, decimalAmount } from '../../shared/money';
import { BuyerNotifications } from '../application';

export class MockMailbox implements BuyerNotifications {
  constructor(private db: PoolClient) {}

  async cancelled(buyerId: string, orderId: string, refund: Money | null, reason: string) {
    let message = 'Ваш заказ ' + orderId + ' отменён. Причина — ' + reason + '.';
    if (refund) message += ' Сумма возврата — ' + decimalAmount(refund) + ' ' + refund.currency + '.';
    await this.db.query('INSERT INTO mock_messages(buyer_id, order_id, message) VALUES ($1,$2,$3)',
      [buyerId, orderId, message]);
  }
}
