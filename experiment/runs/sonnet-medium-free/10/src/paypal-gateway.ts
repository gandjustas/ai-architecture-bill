// Заглушка PayPal. API другое, чем у карточного шлюза: двухшаговый протокол
// «создать PayPal-заказ → захватить (capture) после одобрения плательщиком», суммы строкой в валюте.
// Правила заглушки: плательщик с email, начинающимся на "declined@", отклоняется; остальные проходят.

export interface PayPalOrder {
  id: string;
  status: "CREATED";
  approveUrl: string;
}

export interface PayPalCapture {
  status: "COMPLETED" | "DECLINED";
  captureId?: string;
  reason?: string;
}

let counter = 0;

export async function createPayPalOrder(amountKopecks: number, currency: string, referenceId: string): Promise<PayPalOrder> {
  // В реальном API: purchase_units[0].amount = { currency_code, value: kopecksToDecimal(...) }
  counter += 1;
  const id = `PP-ORDER-${Date.now()}-${counter}`;
  void amountKopecks;
  void currency;
  void referenceId;
  return { id, status: "CREATED", approveUrl: `https://paypal.example/checkout?token=${id}` };
}

/** Захват средств. В реальной системе payerEmail приходит после редиректа покупателя на PayPal. */
export async function capturePayPalOrder(paypalOrderId: string, payerEmail: string): Promise<PayPalCapture> {
  if (payerEmail.toLowerCase().startsWith("declined@")) {
    return { status: "DECLINED", reason: "Платёж отклонён PayPal" };
  }
  return { status: "COMPLETED", captureId: `PP-CAP-${paypalOrderId}` };
}

/** PayPal принимает суммы строкой "123.45" — конвертация из копеек без float. */
export function kopecksToDecimal(k: number): string {
  return `${Math.floor(k / 100)}.${String(k % 100).padStart(2, "0")}`;
}

export interface PayPalRefund {
  status: "COMPLETED" | "FAILED";
  refundId?: string;
  reason?: string;
}

/** Возврат по capture-у PayPal (в реальном API — POST /v2/payments/captures/{id}/refund, сумма строкой). */
export async function refundPayPalCapture(
  captureId: string,
  amountKopecks: number,
  currency: string,
  noteToPayer: string
): Promise<PayPalRefund> {
  void noteToPayer; // note_to_payer в запросе на возврат PayPal
  void kopecksToDecimal(amountKopecks);
  void currency; // возврат — в валюте исходного capture
  return { status: "COMPLETED", refundId: `PP-REF-${captureId}` };
}
