import { Currency, isCurrency } from "./currencies";

/**
 * Заглушка платёжного API PayPal.
 * Отличается от карточного шлюза: двухшаговый интерфейс
 * (создание платежа -> выполнение/списание), другие поля запроса/ответа.
 *
 * Условие заглушки: e-mail аккаунта, оканчивающийся на "@rejected.example.com",
 * отклоняется; остальные — успешное списание.
 */
export interface PayPalCreatePaymentRequest {
  orderId: number;
  amountCents: number;
  currency: Currency;
}

export interface PayPalCreatePaymentResponse {
  paypal_payment_id: string;
  status: "created";
}

export interface PayPalExecuteRequest {
  paypalPaymentId: string;
  paypalEmail: string;
}

export interface PayPalExecuteResult {
  success: boolean;
  paypal_transaction_id?: string;
  decline_reason?: string;
}

export async function createPayment(
  req: PayPalCreatePaymentRequest
): Promise<PayPalCreatePaymentResponse> {
  // имитация вызова внешнего API
  await new Promise((r) => setTimeout(r, 5));

  if (!isCurrency(req.currency)) {
    throw new Error("unsupported currency");
  }
  if (req.amountCents <= 0) {
    throw new Error("invalid amount");
  }
  return {
    paypal_payment_id: `pp-${req.orderId}-${Date.now()}`,
    status: "created",
  };
}

export async function executePayment(req: PayPalExecuteRequest): Promise<PayPalExecuteResult> {
  await new Promise((r) => setTimeout(r, 5));

  const email = (req.paypalEmail ?? "").trim().toLowerCase();
  if (!email || !email.includes("@")) {
    return { success: false, decline_reason: "invalid paypal account" };
  }
  if (email.endsWith("@rejected.example.com")) {
    return { success: false, decline_reason: "paypal account rejected" };
  }
  return {
    success: true,
    paypal_transaction_id: `pptx-${req.paypalPaymentId}`,
  };
}

export interface PayPalRefundRequest {
  paypalTransactionId: string;
  amountCents: number;
  currency: Currency;
}

export interface PayPalRefundResult {
  success: boolean;
  paypal_refund_id?: string;
  decline_reason?: string;
}

/**
 * Заглушка возврата через PayPal: отдельный эндпоинт API (refund),
 * работает по идентификатору транзакции PayPal.
 */
export async function refundPayment(req: PayPalRefundRequest): Promise<PayPalRefundResult> {
  await new Promise((r) => setTimeout(r, 5));

  if (!isCurrency(req.currency)) {
    return { success: false, decline_reason: "unsupported currency" };
  }
  if (req.amountCents <= 0) {
    return { success: false, decline_reason: "invalid amount" };
  }
  if (!req.paypalTransactionId || !req.paypalTransactionId.startsWith("pptx")) {
    return { success: false, decline_reason: "paypal transaction not found" };
  }
  return { success: true, paypal_refund_id: `pprf-${req.paypalTransactionId}` };
}