// Заглушка отправки уведомлений: складывает сообщения в память и пишет в лог.
export interface Notification { to: string; subject: string; body: string }
export const outbox: Notification[] = [];

export async function sendNotification(n: Notification): Promise<void> {
  outbox.push(n);
  if (process.env.NODE_ENV !== 'test') console.log(`[notify] to=${n.to} subject=${n.subject}`);
}
