import type { Notification } from '../domain/Notification';

/** Отправка уведомления во внешний канал (email-провайдер и т.п.). */
export interface NotificationSender {
  send(notification: Notification): Promise<void>;
}

/** Где взять контакт покупателя. Реализуется адаптером к API контекста users. */
export interface RecipientDirectory {
  findEmail(customerId: string): Promise<string | null>;
}
