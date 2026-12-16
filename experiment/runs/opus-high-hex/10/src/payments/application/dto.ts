import type { Currency } from '../../shared/domain/Currency';
import type { Payment, PaymentMethod, PaymentStatus } from '../domain/Payment';

export interface PaymentRefundDto {
  readonly refundId: string;
  readonly amountMinor: number;
  readonly reason: string;
  readonly refundedAt: string;
}

export interface PaymentDto {
  readonly id: string;
  readonly orderId: string;
  /** Регион доставки заказа: платёж видят сотрудники этого региона. */
  readonly orderRegion: string | null;
  readonly method: PaymentMethod;
  /** succeeded — деньги получены (возможно, частично возвращены, см. refundedMinor); refunded — возвращены полностью. */
  readonly status: PaymentStatus;
  /** Сумма в минимальных единицах валюты платежа (= валюты заказа). */
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly card: { readonly brand: string; readonly last4: string } | null;
  readonly paypal: { readonly checkoutId: string; readonly payerEmail: string | null } | null;
  /** Что покупатель должен сделать дальше (для PayPal — перейти на страницу подтверждения). */
  readonly nextAction: { readonly type: 'redirect'; readonly url: string } | null;
  readonly declineReason: string | null;
  /** Всего возвращено по платежу. */
  readonly refundedMinor: number;
  /** Возвраты (при возврате позиций заказа и при его отмене) в порядке выполнения. */
  readonly refunds: readonly PaymentRefundDto[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function toPaymentDto(payment: Payment): PaymentDto {
  const s = payment.toSnapshot();
  const instrument = s.instrument;
  return {
    id: s.id,
    orderId: s.orderId,
    orderRegion: s.orderRegion,
    method: instrument.method,
    status: s.status,
    amountMinor: s.amountMinor,
    currency: s.currency,
    card: instrument.method === 'card' ? { brand: instrument.brand, last4: instrument.last4 } : null,
    paypal:
      instrument.method === 'paypal' ? { checkoutId: instrument.checkoutId, payerEmail: instrument.payerEmail } : null,
    nextAction:
      instrument.method === 'paypal' && s.status === 'pending'
        ? { type: 'redirect', url: instrument.approvalUrl }
        : null,
    declineReason: s.declineReason,
    refundedMinor: payment.refundedAmount.amountMinor,
    refunds: s.refunds.map((r) => ({
      refundId: r.refundId,
      amountMinor: r.amountMinor,
      reason: r.reason,
      refundedAt: r.refundedAt.toISOString(),
    })),
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}
