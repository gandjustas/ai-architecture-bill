import { Notification } from '../domain/order-cancelled-message';

/** Outbound port: delivery channel (e-mail, SMS, ...). */
export interface NotificationSender {
  send(notification: Notification): Promise<void>;
}

/** Outbound port: where to reach a user (implemented by an adapter over the users context). */
export interface RecipientDirectory {
  findEmail(userId: string): Promise<string | null>;
}
