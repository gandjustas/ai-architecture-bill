import { ConflictError, ValidationError } from '../../shared/domain/errors';
import { Money, MoneyDto } from '../../shared/domain/money';

/**
 * Оплата частями: сколько списать этим платежом.
 *
 * - Сумма не указана → весь остаток к оплате.
 * - Сумма — в валюте заказа и больше нуля.
 * - Переплата запрещена: платёж не больше остатка (проверяется ДО обращения к провайдеру,
 *   чтобы лишние деньги вообще не списывались).
 */
export class OverpaymentError extends ConflictError {
  constructor(outstanding: Money) {
    super(
      `Сумма платежа больше остатка к оплате (${outstanding.amountMinor} ${outstanding.currency} в минимальных единицах)`,
      'ORDER_OVERPAYMENT',
    );
  }
}

export function resolvePaymentAmount(outstanding: Money, requested: MoneyDto | undefined): Money {
  if (requested === undefined) return outstanding;
  const amount = Money.fromDto(requested);
  if (amount.currency !== outstanding.currency) {
    throw new ValidationError(
      `Платёж должен быть в валюте заказа (${outstanding.currency})`,
      'PAYMENT_CURRENCY_MISMATCH',
    );
  }
  if (amount.amountMinor <= 0) {
    throw new ValidationError('Сумма платежа должна быть больше нуля', 'INVALID_PAYMENT_AMOUNT');
  }
  assertNoOverpayment(amount, outstanding);
  return amount;
}

export function assertNoOverpayment(amount: Money, outstanding: Money): void {
  if (outstanding.isLessThan(amount)) {
    throw new OverpaymentError(outstanding);
  }
}
