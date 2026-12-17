import { Currency } from '../currency';

/**
 * Notification stub.
 *
 * In a real implementation this would send an email/push/SMS to the buyer.
 * Here it only logs the message, simulating the delivery delay.
 */

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface NotificationRecipient {
  email: string;
  name: string;
}

export interface OrderCancelledInfo {
  orderId: number;
  totalCents: number;
  currency: Currency;
  reason: string;
  refunded: boolean;
  paymentMethod: 'card' | 'paypal' | null;
}

export async function sendOrderCancelledNotification(
  recipient: NotificationRecipient,
  info: OrderCancelledInfo,
): Promise<void> {
  // Simulate notification service latency.
  await delay(100);

  const refundPart = info.refunded
    ? ` Funds are being refunded (${info.totalCents} cents ${info.currency} via ${info.paymentMethod ?? 'unknown provider'}).`
    : '';
  const message = `Order #${info.orderId} has been cancelled. Reason: ${info.reason}.${refundPart}`;

  // Stub delivery: log instead of sending.
  console.log(
    `[notification] to=${recipient.email} (${recipient.name}) :: ${message}`,
  );
}