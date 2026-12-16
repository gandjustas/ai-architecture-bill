import { HttpError, invalid } from "./http";
import { Currency, Money } from "./money";

export type Payment =
  | { method: "card"; token: unknown }
  | { method: "paypal"; orderId: unknown };

export type PaymentMethod = Payment["method"];

export function readPayment(body: Record<string, unknown>): Payment {
  const { method = "card", card_token, paypal_order_id } = body;
  switch (method) {
    case "card":
      return { method, token: card_token };
    case "paypal":
      return { method, orderId: paypal_order_id };
    default:
      return invalid("method must be card or paypal");
  }
}

function authorizeTestCard(token: unknown, paymentId: string, money: Money): string {
  if (token === "tok_declined") {
    throw new HttpError(402, "card_declined", "Test card declined");
  }
  if (token !== "tok_approved") invalid("Unknown test card token");
  return `card-charge:${paymentId}:${money.currency}:${money.amountMinor}`;
}

interface PayPalAmount {
  currency_code: Currency;
  value: string;
}

function toPayPalAmount(money: Money): PayPalAmount {
  // All supported currencies have two decimal places. Format without rounding.
  const digits = money.amountMinor.padStart(3, "0");
  return { currency_code: money.currency, value: `${digits.slice(0, -2)}.${digits.slice(-2)}` };
}

function captureTestPayPalOrder(
  orderId: string,
  request: { paymentId: string; amount: PayPalAmount },
): { status: "COMPLETED"; id: string } | { status: "DECLINED" } | undefined {
  switch (orderId) {
    case "PAYPAL-APPROVED":
      return {
        status: "COMPLETED",
        id: `paypal-capture:${request.paymentId}:${request.amount.currency_code}:${request.amount.value}`,
      };
    case "PAYPAL-DECLINED":
      return { status: "DECLINED" };
  }
}

export function completePayment(payment: Payment, paymentId: string, money: Money): string {
  if (payment.method === "card") {
    return authorizeTestCard(payment.token, paymentId, money);
  }

  if (typeof payment.orderId !== "string") invalid("paypal_order_id must be a string");
  const capture = captureTestPayPalOrder(payment.orderId, { paymentId, amount: toPayPalAmount(money) });
  if (!capture) invalid("Unknown test PayPal order ID");
  if (capture.status === "DECLINED") {
    throw new HttpError(402, "paypal_declined", "Test PayPal payment declined");
  }
  return capture.id;
}

function refundTestCardCharge(chargeId: string, refundId: string, money: Money, reason: string | null) {
  return { id: `card-refund:${chargeId}:${refundId}:${money.currency}:${money.amountMinor}`, reason };
}

function refundTestPayPalCapture(
  captureId: string,
  request: { refundId: string; amount: PayPalAmount; note_to_payer: string | null },
) {
  return {
    id: `paypal-refund:${captureId}:${request.refundId}:${request.amount.currency_code}:${request.amount.value}`,
    note_to_payer: request.note_to_payer,
  };
}

export function refundPayment(
  method: PaymentMethod, reference: string, refundId: string, money: Money, reason: string | null,
) {
  if (method === "card") return refundTestCardCharge(reference, refundId, money, reason);
  const refund = refundTestPayPalCapture(reference, { refundId, amount: toPayPalAmount(money), note_to_payer: reason });
  return { id: refund.id, reason: refund.note_to_payer };
}
