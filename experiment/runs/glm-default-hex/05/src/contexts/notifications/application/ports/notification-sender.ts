/**
 * Port: outbound user notifications (email/push/SMS/...).
 * Implemented by a stub in infrastructure; replaceable by a real provider
 * adapter without touching the notifications application layer.
 */

export type NotificationInput = {
  userId: string;
  subject: string;
  body: string;
};

export interface NotificationSender {
  send(input: NotificationInput): Promise<void>;
}
