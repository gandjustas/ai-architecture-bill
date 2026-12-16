// Заглушка отправки уведомлений покупателю: «письма» просто записываются в список.
export interface Notification {
  user_id: number;
  text: string;
  sent_at: string;
}

const sentNotifications: Notification[] = [];

export function sendNotification(userId: number, text: string): void {
  sentNotifications.push({ user_id: userId, text, sent_at: new Date().toISOString() });
  console.log(`[notification] user ${userId}: ${text}`);
}

// Для тестов: что уже отправлено данному пользователю.
export function getSentNotifications(userId: number): Notification[] {
  return sentNotifications.filter((n) => n.user_id === userId);
}

export function clearNotifications(): void {
  sentNotifications.length = 0;
}
