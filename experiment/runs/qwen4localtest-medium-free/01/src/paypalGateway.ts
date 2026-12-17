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
  currency?: string;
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