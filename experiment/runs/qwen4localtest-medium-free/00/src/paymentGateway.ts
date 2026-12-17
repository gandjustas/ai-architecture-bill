/**
 * Заглушка платёжного шлюза.
 * Условие заглушки: карта, оканчивающаяся на "0002", отклоняется;
 * остальные карты (и отсутствие номера) — успешная оплата.
 */
export interface ChargeRequest {
  orderId: number;
  amountCents: number;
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

  const digits = (req.cardNumber ?? "").replace(/\D/g, "");
  if (digits.endsWith("0002")) {
    return { success: false, declineReason: "card declined by issuer" };
  }
  if (req.amountCents <= 0) {
    return { success: false, declineReason: "invalid amount" };
  }
  return { success: true, gatewayRef: `gw-${req.orderId}-${Date.now()}` };
}