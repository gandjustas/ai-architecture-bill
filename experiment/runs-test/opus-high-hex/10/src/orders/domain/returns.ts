import { ValidationError } from '../../shared/domain/errors';
import { assertPositiveInt, type Kopecks } from '../../shared/domain/money';

/**
 * Возврат части позиций заказа без его отмены.
 *
 * Сумма к возврату считается по возвращаемым позициям с учётом скидки заказа. Чтобы округление не накапливалось,
 * считаем не долю каждого возврата отдельно, а стоимость всего возвращённого на сегодня:
 *
 *   стоимость(G) = G − floor(скидка × G / сумма_позиций),   G — сумма «цена × количество» возвращённых позиций,
 *   возврат      = стоимость(G_после) − стоимость(G_до).
 *
 * Стоимость монотонна, а для всего заказа равна его сумме после скидки, поэтому любые серии возвратов в сумме
 * не превышают оплаченного и, вернув всё, покупатель получает ровно то, что заплатил.
 */
export function discountedValue(grossKopecks: Kopecks, subtotalKopecks: Kopecks, discountKopecks: Kopecks): Kopecks {
  if (subtotalKopecks === 0 || discountKopecks === 0) return grossKopecks;
  // BigInt: произведение сумм в копейках может выйти за пределы точных чисел double.
  const share = (BigInt(discountKopecks) * BigInt(grossKopecks)) / BigInt(subtotalKopecks);
  return grossKopecks - Number(share);
}

export interface ReturnItem {
  readonly productId: string;
  readonly quantity: number;
}

/** Часть возврата, приходящаяся на один платёж. */
export interface RefundAllocation {
  readonly paymentId: string;
  readonly amountKopecks: Kopecks;
}

/**
 * Распределяет сумму возврата по платежам: по порядку оплаты, с каждого — не больше того, что по нему ещё
 * не возвращено. Так возврат проходит через минимум платежей и никогда не превышает ни один из них.
 */
export function allocateRefund(
  amountKopecks: Kopecks,
  payments: readonly { paymentId: string; refundableKopecks: Kopecks }[],
): RefundAllocation[] {
  const allocations: RefundAllocation[] = [];
  let rest = amountKopecks;
  for (const payment of payments) {
    if (rest === 0) break;
    const part = Math.min(rest, payment.refundableKopecks);
    if (part > 0) {
      allocations.push({ paymentId: payment.paymentId, amountKopecks: part });
      rest -= part;
    }
  }
  if (rest > 0) throw new Error(`Refund of ${amountKopecks} exceeds the refundable balance of the payments`);
  return allocations;
}

/** Нормализует список возвращаемых позиций: непустой, количества — целые > 0, каждый товар один раз. */
export function parseReturnItems(items: readonly ReturnItem[]): ReturnItem[] {
  if (items.length === 0) {
    throw new ValidationError('empty_return', 'At least one item must be returned', { field: 'items' });
  }
  const seen = new Set<string>();
  return items.map((item) => {
    if (seen.has(item.productId)) {
      throw new ValidationError('duplicate_return_item', `Product ${item.productId} appears twice in the return`, {
        productId: item.productId,
      });
    }
    seen.add(item.productId);
    assertPositiveInt(item.quantity, 'quantity');
    return { productId: item.productId, quantity: item.quantity };
  });
}

export const MAX_RETURN_REASON_LENGTH = 255;

export function parseReturnReason(raw: string): string {
  const reason = raw.trim().replace(/\s+/g, ' ');
  if (reason.length === 0 || reason.length > MAX_RETURN_REASON_LENGTH) {
    throw new ValidationError('invalid_return_reason', `Return reason must be 1..${MAX_RETURN_REASON_LENGTH} characters long`, {
      field: 'reason',
    });
  }
  return reason;
}
