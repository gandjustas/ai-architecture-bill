import crypto from 'crypto';

/**
 * Notification stub — NOT a real email/messaging provider.
 * Every "sent" notification is logged and returned with an opaque id.
 *
 * The recipient email is validated; anything else is marked as sent.
 */
export interface Notification {
  /** Recipient email address. */
  to: string;
  subject: string;
  body: string;
}

export interface NotificationResult {
  success: boolean;
  /** Present on success — opaque id of the sent notification. */
  id?: string;
  /** Present on failure — machine-readable reason. */
  error?: string;
}

export async function sendNotification(input: Notification): Promise<NotificationResult> {
  const to = typeof input.to === 'string' ? input.to.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return { success: false, error: 'invalid_recipient_email' };
  }
  if (!input.subject || !input.body) {
    return { success: false, error: 'invalid_notification_content' };
  }

  const id = `notif_${crypto.randomUUID()}`;
  console.log(`[notify] to=${to} subject="${input.subject}" id=${id}`);
  console.log(`[notify] body: ${input.body}`);
  return { success: true, id };
}
