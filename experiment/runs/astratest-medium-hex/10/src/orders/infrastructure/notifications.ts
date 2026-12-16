import type { PoolClient } from 'pg'
import type { BuyerNotifications } from '../application'
import { Money, decimalAmount } from '../../shared/money'

export class StubBuyerMailbox implements BuyerNotifications {
  constructor(private db: PoolClient) {}
  async cancelled(userId: string, orderId: string, refund: Money | null, reason: string) {
    const text = 'Заказ ' + orderId + ' отменён. Причина: ' + reason +
      (refund === null ? '' : ' Возвращено ' + decimalAmount(refund) + ' ' + refund.currency + '.')
    await this.db.query('INSERT INTO cancellation_notifications(order_id,user_id,message) VALUES ($1,$2,$3)',
      [orderId, userId, text])
  }
}
