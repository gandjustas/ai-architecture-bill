import type { PoolClient } from 'pg'
import type { BuyerNotifications } from '../application'

export class StubBuyerMailbox implements BuyerNotifications {
  constructor(private db: PoolClient) {}
  async cancelled(userId: string, orderId: string, refundedKopecks: number | null) {
    const text = 'Заказ ' + orderId + ' отменён.' +
      (refundedKopecks === null ? '' : ' Возвращено ' + refundedKopecks + ' коп.')
    await this.db.query('INSERT INTO cancellation_notifications(order_id,user_id,message) VALUES ($1,$2,$3)',
      [orderId, userId, text])
  }
}
