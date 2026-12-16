import type { Notification } from './Notification';

export interface NotificationRepository {
  save(notification: Notification): Promise<void>;
  listByRecipient(recipientId: string): Promise<Notification[]>;
}
