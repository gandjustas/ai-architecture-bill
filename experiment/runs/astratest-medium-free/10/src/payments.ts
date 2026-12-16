import { HttpError } from "./auth";
import { randomUUID } from "node:crypto";
import { Currency, formatMinorUnits, isCurrency } from "./money";

type CardToken = "test_success" | "test_decline";
type PayPalApproval = "paypal_approved" | "paypal_denied";
type Payment = { method: "card"; token: CardToken } | { method: "paypal"; approval: PayPalApproval };

const minimumPayment: Record<Currency, bigint> = { RUB: 10_000n, USD: 200n, EUR: 200n };

export function parsePayment(body: Record<string, unknown> | undefined): Payment {
  const method = body?.payment_method;
  if (method === "card" || method === undefined) {
    const token = body?.card_token;
    if (token !== "test_success" && token !== "test_decline")
      throw new HttpError(400, "Invalid test card token");
    return { method: "card", token };
  }
  if (method === "paypal") {
    const approval = body?.approval_id;
    if (approval !== "paypal_approved" && approval !== "paypal_denied")
      throw new HttpError(400, "Invalid test PayPal approval ID");
    return { method, approval };
  }
  throw new HttpError(400, "Unknown payment method");
}

function chargeCard(token: CardToken, minorUnits: bigint, currency: Currency): boolean {
  return token === "test_success" && minorUnits >= 0n && isCurrency(currency);
}

function capturePayPal(request: { approvalId: PayPalApproval; amount: { currency: Currency; value: string } }) {
  const completed = request.approvalId === "paypal_approved" && /^\d+\.\d{2}$/.test(request.amount.value);
  return { status: completed ? "COMPLETED" : "DENIED" };
}

export function checkOrderMinimum(total: bigint, currency: Currency) {
  const minimum = minimumPayment[currency];
  if (total < minimum)
    throw new HttpError(409, "Minimum order payment is " + formatMinorUnits(minimum) + " " + currency);
}

export function collectPayment(payment: Payment, minorUnits: bigint, currency: Currency) {
  if (payment.method === "card") {
    if (!chargeCard(payment.token, minorUnits, currency)) throw new HttpError(402, "Card declined");
    return;
  }
  const capture = capturePayPal({
    approvalId: payment.approval,
    amount: { currency, value: formatMinorUnits(minorUnits) }
  });
  if (capture.status !== "COMPLETED") throw new HttpError(402, "PayPal capture denied");
}

function refundCard(paymentId: number, minorUnits: bigint, currency: Currency) {
  return "card-refund-payment-" + paymentId + "-" + currency + "-" + minorUnits + "-" + randomUUID();
}

function refundPayPal(request: { invoiceId: string; amount: { currency: Currency; value: string } }) {
  return { id: "paypal-refund-" + request.invoiceId + "-" + request.amount.currency + "-" + request.amount.value + "-" + randomUUID() };
}

export function refundPayment(method: string, paymentId: number, amount: bigint, currency: Currency) {
  if (method === "card") return refundCard(paymentId, amount, currency);
  if (method === "paypal") return refundPayPal({
    invoiceId: "payment-" + paymentId, amount: { currency, value: formatMinorUnits(amount) }
  }).id;
  throw new Error("Missing original payment provider");
}
