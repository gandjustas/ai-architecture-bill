import { Notification, orderCancelledNotification } from '../domain/notification';

/** Delivery channel (e-mail, SMS, ...). */
export interface NotificationSender {
  send(notification: Notification): Promise<void>;
}

/** What notifications needs from the users context. */
export interface CustomerContactsPort {
  emailOf(customerId: string): Promise<string | null>;
}

export interface OrderCancelledNotice {
  orderId: string;
  customerId: string;
  totalKopecks: number;
  currency: string;
  reason: string;
  refund: { methods: string[]; amountKopecks: number; currency: string } | null;
}

export class NotifyOrderCancelled {
  constructor(
    private readonly contacts: CustomerContactsPort,
    private readonly sender: NotificationSender,
  ) {}

  async execute(notice: OrderCancelledNotice): Promise<void> {
    const email = await this.contacts.emailOf(notice.customerId);
    if (!email) return;
    await this.sender.send(orderCancelledNotification({ recipient: email, ...notice }));
  }
}
