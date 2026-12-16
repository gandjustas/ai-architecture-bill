import { HttpError, invalid, objectBody } from "./http";
import { Currency, Money } from "./money";

export type Payment =
  | { method: "card"; token: unknown }
  | { method: "paypal"; orderId: unknown };

export type PaymentMethod = Payment["method"];

export function readPayment(value: unknown): Payment {
  const { method = "card", card_token, paypal_order_id } = objectBody(value);
  switch (method) {
    case "card":
      return { method, token: card_token };
    case "paypal":
      return { method, orderId: paypal_order_id };
    default:
      return invalid("method must be card or paypal");
  }
}

function authorizeTestCard(token: unknown, shopOrderId: string, money: Money): string {
  if (token === "tok_declined") {
    throw new HttpError(402, "card_declined", "Test card declined");
  }
  if (token !== "tok_approved") invalid("Unknown test card token");
  return `card-charge:${shopOrderId}:${money.currency}:${money.amountMinor}`;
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
  request: { shopOrderId: string; amount: PayPalAmount },
): { status: "COMPLETED"; id: string } | { status: "DECLINED" } | undefined {
  switch (orderId) {
    case "PAYPAL-APPROVED":
      return {
        status: "COMPLETED",
        id: `paypal-capture:${request.shopOrderId}:${request.amount.currency_code}:${request.amount.value}`,
      };
    case "PAYPAL-DECLINED":
      return { status: "DECLINED" };
  }
}

export function completePayment(payment: Payment, shopOrderId: string, money: Money): string {
  if (payment.method === "card") {
    return authorizeTestCard(payment.token, shopOrderId, money);
  }

  if (typeof payment.orderId !== "string") invalid("paypal_order_id must be a string");
  const capture = captureTestPayPalOrder(payment.orderId, { shopOrderId, amount: toPayPalAmount(money) });
  if (!capture) invalid("Unknown test PayPal order ID");
  if (capture.status === "DECLINED") {
    throw new HttpError(402, "paypal_declined", "Test PayPal payment declined");
  }
  return capture.id;
}

function refundTestCardCharge(chargeId: string, money: Money, reason: string) {
  return { id: `card-refund:${chargeId}:${money.currency}:${money.amountMinor}`, reason };
}

function refundTestPayPalCapture(captureId: string, request: { amount: PayPalAmount; note_to_payer: string }) {
  return {
    id: `paypal-refund:${captureId}:${request.amount.currency_code}:${request.amount.value}`,
    note_to_payer: request.note_to_payer,
  };
}

export function refundPayment(method: PaymentMethod, reference: string, money: Money, reason: string) {
  if (method === "card") return refundTestCardCharge(reference, money, reason);
  const refund = refundTestPayPalCapture(reference, { amount: toPayPalAmount(money), note_to_payer: reason });
  return { id: refund.id, reason: refund.note_to_payer };
}
