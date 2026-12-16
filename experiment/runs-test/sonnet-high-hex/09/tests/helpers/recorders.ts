import { NotificationSender } from '../../src/notifications/application/ports';
import { Notification } from '../../src/notifications/domain/order-cancelled-message';
import { CardProcessor, ProviderRefundResult } from '../../src/payments/application/ports';
import { StubCardProcessor } from '../../src/payments/infrastructure/stub-card-processor';

export class RecordingNotificationSender implements NotificationSender {
  readonly sent: Notification[] = [];
  failing = false;

  async send(notification: Notification): Promise<void> {
    if (this.failing) throw new Error('mail server is down');
    this.sent.push(notification);
  }
}

/** Card processor stub that can be told to refuse refunds and remembers what it refunded. */
export class RecordingCardProcessor implements CardProcessor {
  readonly refunds: { reference: string; amountKopecks: number; currency: string; reason: string }[] = [];
  readonly authorizations: { amountKopecks: number; currency: string }[] = [];
  refundsFail = false;
  private readonly inner = new StubCardProcessor();

  authorize(request: Parameters<CardProcessor['authorize']>[0]) {
    this.authorizations.push({ amountKopecks: request.amountKopecks, currency: request.currency });
    return this.inner.authorize(request);
  }

  async refund(request: Parameters<CardProcessor['refund']>[0]): Promise<ProviderRefundResult> {
    this.refunds.push(request);
    return this.refundsFail
      ? { succeeded: false, failureReason: 'processor_unavailable' }
      : this.inner.refund();
  }
}

import { PayPalGateway } from '../../src/payments/application/ports';
import { StubPayPalGateway } from '../../src/payments/infrastructure/stub-paypal-gateway';

/** PayPal stub that remembers refunds and can be told to refuse them. */
export class RecordingPayPalGateway implements PayPalGateway {
  readonly refunds: { captureId: string; amountKopecks: number; currency: string; reason: string }[] = [];
  refundsFail = false;
  private readonly inner = new StubPayPalGateway();

  readonly currencies: string[] = [];

  createOrder(request: Parameters<PayPalGateway['createOrder']>[0]) {
    this.currencies.push(request.currency);
    return this.inner.createOrder(request);
  }

  capture(request: Parameters<PayPalGateway['capture']>[0]) {
    return this.inner.capture(request);
  }

  async refundCapture(
    request: Parameters<PayPalGateway['refundCapture']>[0],
  ): Promise<ProviderRefundResult> {
    this.refunds.push(request);
    return this.refundsFail ? { succeeded: false, failureReason: 'paypal_unavailable' } : this.inner.refundCapture(request);
  }
}
