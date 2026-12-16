import { HttpError, invalid, objectBody } from "./http";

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

function authorizeTestCard(token: unknown): void {
  if (token === "tok_declined") {
    throw new HttpError(402, "card_declined", "Test card declined");
  }
  if (token !== "tok_approved") invalid("Unknown test card token");
}

function captureTestPayPalOrder(orderId: string): { status: "COMPLETED" | "DECLINED" } | undefined {
  switch (orderId) {
    case "PAYPAL-APPROVED":
      return { status: "COMPLETED" };
    case "PAYPAL-DECLINED":
      return { status: "DECLINED" };
  }
}

export function completePayment(payment: Payment, shopOrderId: string): string {
  if (payment.method === "card") {
    authorizeTestCard(payment.token);
    return `card-charge:${shopOrderId}`;
  }

  if (typeof payment.orderId !== "string") invalid("paypal_order_id must be a string");
  const capture = captureTestPayPalOrder(payment.orderId);
  if (!capture) invalid("Unknown test PayPal order ID");
  if (capture.status === "DECLINED") {
    throw new HttpError(402, "paypal_declined", "Test PayPal payment declined");
  }
  return `paypal-capture:${shopOrderId}`;
}

function refundTestCardCharge(chargeId: string): string {
  return `card-refund:${chargeId}`;
}

function refundTestPayPalCapture(captureId: string): { id: string } {
  return { id: `paypal-refund:${captureId}` };
}

export function refundPayment(method: PaymentMethod, reference: string): string {
  return method === "card" ? refundTestCardCharge(reference) : refundTestPayPalCapture(reference).id;
}
