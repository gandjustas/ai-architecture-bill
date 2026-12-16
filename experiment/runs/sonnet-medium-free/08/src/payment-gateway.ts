// Заглушка платёжного шлюза. В реальной системе здесь был бы HTTP-вызов провайдера.
// Правила заглушки:
//  - номер карты проходит проверку Луна, срок действия не истёк, CVC — 3 цифры;
//  - карта, оканчивающаяся на 0002, отклоняется (недостаточно средств);
//  - остальные карты успешно списываются.

export interface CardData {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
}

export interface ChargeResult {
  ok: boolean;
  reference?: string;
  reason?: string;
}

function luhn(num: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = num.length - 1; i >= 0; i--) {
    let d = num.charCodeAt(i) - 48;
    if (alt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function validateCard(card: CardData): string | null {
  if (!/^\d{13,19}$/.test(card.number) || !luhn(card.number)) return "Неверный номер карты";
  if (!Number.isInteger(card.expMonth) || card.expMonth < 1 || card.expMonth > 12) return "Неверный месяц";
  const now = new Date();
  const y = card.expYear < 100 ? 2000 + card.expYear : card.expYear;
  if (!Number.isInteger(y) || y < now.getFullYear() || (y === now.getFullYear() && card.expMonth < now.getMonth() + 1)) {
    return "Срок действия карты истёк";
  }
  if (!/^\d{3}$/.test(card.cvc)) return "Неверный CVC";
  return null;
}

let counter = 0;

export async function charge(card: CardData, amountKopecks: number, currency: string): Promise<ChargeResult> {
  if (card.number.endsWith("0002")) return { ok: false, reason: "Недостаточно средств" };
  counter += 1;
  return { ok: true, reference: `stub-${Date.now()}-${counter}-${amountKopecks}${currency}` };
}

export interface RefundResult {
  ok: boolean;
  reference?: string;
  reason?: string;
}

/** Возврат по карте: по ссылке исходного списания. Заглушка всегда успешна. */
export async function refund(
  chargeReference: string,
  amountKopecks: number,
  currency: string,
  reason: string
): Promise<RefundResult> {
  void reason; // в реальном шлюзе причина передаётся в запросе на возврат
  counter += 1;
  return { ok: true, reference: `stub-refund-${counter}-${chargeReference}-${amountKopecks}${currency}` };
}
