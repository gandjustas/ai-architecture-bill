import { UnknownPromoCodeError } from './errors';

/**
 * Промокод, который покупатель вводит при оформлении заказа.
 * Регистр и пробелы по краям не важны: « sale20 » — это SALE20.
 * Известные промокоды и их скидки в процентах — бизнес-правило контекста orders.
 */
const PROMO_CODE_PERCENTS: Readonly<Record<string, number>> = {
  SALE20: 20,
};

export class PromoCode {
  private constructor(
    readonly code: string,
    /** Скидка по промокоду, % от суммы заказа. */
    readonly percent: number,
  ) {}

  /** Пустой ввод — промокода нет; неизвестный промокод — ошибка, а не тихое игнорирование. */
  static parse(raw: string | null | undefined): PromoCode | null {
    const code = (raw ?? '').trim().toUpperCase();
    if (code === '') return null;
    const percent = PROMO_CODE_PERCENTS[code];
    if (percent === undefined) throw new UnknownPromoCodeError(code);
    return new PromoCode(code, percent);
  }
}
