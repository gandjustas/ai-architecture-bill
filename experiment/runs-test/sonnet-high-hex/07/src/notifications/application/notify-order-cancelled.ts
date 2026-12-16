import { buildOrderCancelledNotification, OrderCancelledNotice } from '../domain/order-cancelled-message';
import { NotificationSender, RecipientDirectory } from './ports';

/** Tells the customer that their order was cancelled (and what is refunded). */
export class NotifyOrderCancelled {
  constructor(private readonly deps: { recipients: RecipientDirectory; sender: NotificationSender }) {}

  async execute(input: { userId: string } & OrderCancelledNotice): Promise<void> {
    const email = await this.deps.recipients.findEmail(input.userId);
    if (!email) {
      return; // nobody to notify
    }
    await this.deps.sender.send(buildOrderCancelledNotification(email, input));
  }
}
