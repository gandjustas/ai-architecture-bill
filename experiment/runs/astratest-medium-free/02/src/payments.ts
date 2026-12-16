import { HttpError } from "./auth";

type CardToken = "test_success" | "test_decline";
type PayPalApproval = "paypal_approved" | "paypal_denied";
type Payment = { method: "card"; token: CardToken } | { method: "paypal"; approval: PayPalApproval };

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

function chargeCard(token: CardToken, amountKopecks: bigint): boolean {
  return token === "test_success" && amountKopecks >= 0n;
}

function capturePayPal(request: { approvalId: PayPalApproval; amount: { currency: "RUB"; value: string } }) {
  const completed = request.approvalId === "paypal_approved" && /^\d+\.\d{2}$/.test(request.amount.value);
  return { status: completed ? "COMPLETED" : "DENIED" };
}

export function collectPayment(payment: Payment, amountKopecks: bigint) {
  if (payment.method === "card") {
    if (!chargeCard(payment.token, amountKopecks)) throw new HttpError(402, "Card declined");
    return;
  }
  const capture = capturePayPal({
    approvalId: payment.approval,
    amount: { currency: "RUB", value: formatRubles(amountKopecks) }
  });
  if (capture.status !== "COMPLETED") throw new HttpError(402, "PayPal capture denied");
}

function formatRubles(amount: bigint) {
  return amount / 100n + "." + (amount % 100n).toString().padStart(2, "0");
}

// Each stub uses the merchant order ID to identify the original payment.
function refundCard(orderId: number, amountKopecks: bigint) {
  return "card-refund-" + orderId + "-" + amountKopecks;
}

function refundPayPal(request: { invoiceId: string; amount: { currency: "RUB"; value: string } }) {
  return { id: "paypal-refund-" + request.invoiceId + "-" + request.amount.value };
}

export function refundPayment(method: string, orderId: number, amount: bigint) {
  if (method === "card") return refundCard(orderId, amount);
  if (method === "paypal") return refundPayPal({
    invoiceId: String(orderId), amount: { currency: "RUB", value: formatRubles(amount) }
  }).id;
  throw new Error("Missing original payment provider");
}
