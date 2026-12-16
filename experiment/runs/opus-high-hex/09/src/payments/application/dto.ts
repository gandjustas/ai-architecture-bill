import type { Currency } from '../../shared/domain/Currency';
import type { Payment, PaymentMethod, PaymentStatus } from '../domain/Payment';

export interface PaymentDto {
  readonly id: string;
  readonly orderId: string;
  /** Регион доставки заказа: платёж видят сотрудники этого региона. */
  readonly orderRegion: string | null;
  readonly method: PaymentMethod;
  readonly status: PaymentStatus;
  /** Сумма в минимальных единицах валюты платежа (= валюты заказа). */
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly card: { readonly brand: string; readonly last4: string } | null;
  readonly paypal: { readonly checkoutId: string; readonly payerEmail: string | null } | null;
  /** Что покупатель должен сделать дальше (для PayPal — перейти на страницу подтверждения). */
  readonly nextAction: { readonly type: 'redirect'; readonly url: string } | null;
  readonly declineReason: string | null;
  readonly refund: { readonly refundId: string; readonly refundedAt: string; readonly reason: string | null } | null;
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
    refund: s.refundId && s.refundedAt ? { refundId: s.refundId, refundedAt: s.refundedAt.toISOString(), reason: s.refundReason } : null,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}
