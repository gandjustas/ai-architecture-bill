import { randomUUID } from 'crypto';

export interface CardInput {
  number: string;
  holder: string;
  /** Срок действия в формате MM/YY. */
  expiry: string;
  cvc: string;
}

export interface GatewayResult {
  status: 'succeeded' | 'failed';
  transactionId: string;
  message: string;
}

function fail(message: string): GatewayResult {
  return { status: 'failed', transactionId: randomUUID(), message };
}

/**
 * Заглушка платёжного шлюза (вместо интеграции с реальным провайдером).
 * Синхронно «проводит» платёж по правилам:
 *  - карта с номером, оканчивающимся на "0000", — отказ "недостаточно средств";
 *  - просроченная карта или некорректные реквизиты — отказ;
 *  - любая другая карта — успех.
 * Реальные карты не сохраняются: наружу отдаём только последние 4 цифры.
 */
export function charge(amountKopecks: number, card: CardInput): GatewayResult {
  if (!Number.isInteger(amountKopecks) || amountKopecks <= 0) {
    return fail('Некорректная сумма платежа');
  }

  const digits = card.number.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) {
    return fail('Некорректный номер карты');
  }

  const expiryMatch = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(card.expiry);
  if (!expiryMatch) {
    return fail('Некорректный срок действия карты (ожидается формат MM/YY)');
  }
  const month = Number(expiryMatch[1]);
  const year = 2000 + Number(expiryMatch[2]);
  // Карта действительна до конца указанного месяца.
  const expiresAt = new Date(year, month, 1);
  if (expiresAt.getTime() <= Date.now()) {
    return fail('Карта просрочена');
  }

  if (!/^\d{3,4}$/.test(card.cvc)) {
    return fail('Некорректный CVC-код');
  }
  if (card.holder.trim().length < 2) {
    return fail('Некорректное имя держателя карты');
  }

  if (digits.endsWith('0000')) {
    return fail('Недостаточно средств на карте');
  }

  return {
    status: 'succeeded',
    transactionId: randomUUID(),
    message: 'Платёж успешно проведён (тестовый шлюз)',
  };
}
