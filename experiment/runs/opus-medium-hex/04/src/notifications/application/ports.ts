import { Notification } from '../domain/notification';

/** Исходящий порт отправки уведомлений. */
export interface NotificationSender {
  send(notification: Notification): Promise<void>;
}

/** Исходящий порт к справочнику получателей (контекст users). */
export interface RecipientDirectory {
  emailOf(customerId: string): Promise<string | null>;
}
