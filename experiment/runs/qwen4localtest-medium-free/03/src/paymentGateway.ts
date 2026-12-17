/**
 * Заглушка платёжного шлюза (карточный провайдер).
 * Условие заглушки: карта, оканчивающаяся на "0002", отклоняется;
 * остальные карты (и отсутствие номера) — успешная оплата.
 * Платёж проходит в валюте заказа (RUB/USD/EUR).
 */
import { Currency, isCurrency } from "./currencies";

export interface ChargeRequest {
  orderId: number;
  amountCents: number;
  currency: Currency;
  cardNumber?: string;
}

export interface ChargeResult {
  success: boolean;
  gatewayRef?: string;
  declineReason?: string;
}

export async function charge(req: ChargeRequest): Promise<ChargeResult> {
  // имитация сетевой задержки шлюза
  await new Promise((r) => setTimeout(r, 5));

  if (!isCurrency(req.currency)) {
    return { success: false, declineReason: "unsupported currency" };
  }
  const digits = (req.cardNumber ?? "").replace(/\D/g, "");
  if (digits.endsWith("0002")) {
    return { success: false, declineReason: "card declined by issuer" };
  }
  if (req.amountCents <= 0) {
    return { success: false, declineReason: "invalid amount" };
  }
  return { success: true, gatewayRef: `gw-${req.orderId}-${Date.now()}` };
}

export interface RefundRequest {
  orderId: number;
  amountCents: number;
  currency: Currency;
  gatewayRef?: string | null;
}

export interface RefundResult {
  success: boolean;
  refundId?: string;
  declineReason?: string;
}

/**
 * Заглушка возврата через карточный шлюз.
 * Успешен, если сумма корректна и исходная операция найдена по gatewayRef.
 */
export async function refund(req: RefundRequest): Promise<RefundResult> {
  await new Promise((r) => setTimeout(r, 5));

  if (!isCurrency(req.currency)) {
    return { success: false, declineReason: "unsupported currency" };
  }
  if (req.amountCents <= 0) {
    return { success: false, declineReason: "invalid amount" };
  }
  if (!req.gatewayRef) {
    return { success: false, declineReason: "original transaction not found" };
  }
  return { success: true, refundId: `rf-${req.orderId}-${Date.now()}` };
}