import { Currency } from '../../../domain/shared/currency';

/** Port declared by the orders context; implemented in infrastructure (stub). */
export interface NotificationService {
  /** Sends the customer a cancellation notification. */
  sendOrderCancelled(input: {
    readonly email: string;
    readonly orderId: string;
    readonly currency: Currency;
    readonly refundedAmountKopecks: number | null;
    readonly refundId: string | null;
    readonly reason: string;
  }): Promise<void>;
}
