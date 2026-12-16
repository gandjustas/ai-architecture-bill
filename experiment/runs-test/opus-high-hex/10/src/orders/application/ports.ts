import type { Actor } from '../../shared/domain/Actor';
import type { Currency } from '../../shared/domain/money';

/**
 * Исходящий порт контекста orders к каталогу. Контекст orders сам описывает,
 * что ему нужно; адаптер к контексту catalog собирается в composition root.
 */
export interface CatalogProduct {
  readonly id: string;
  readonly name: string;
  readonly priceKopecks: number;
  readonly currency: Currency;
  readonly stock: number;
}

export interface StockLine {
  readonly productId: string;
  readonly quantity: number;
}

export type ReservationResult =
  | { ok: true }
  | { ok: false; reason: 'not_found'; productId: string }
  | { ok: false; reason: 'insufficient_stock'; productId: string; requested: number; available: number };

export interface CatalogGateway {
  getProducts(ids: readonly string[]): Promise<CatalogProduct[]>;
  /** Списывает остатки атомарно: либо все строки, либо ни одной. */
  reserve(lines: readonly StockLine[]): Promise<ReservationResult>;
  release(lines: readonly StockLine[]): Promise<void>;
}

/**
 * Исходящий порт контекста orders к оплатам: вернуть покупателю деньги
 * за заказ через того же провайдера, которым он платил.
 */
export interface RefundRequest {
  readonly orderId: string;
  readonly paymentId: string;
  readonly amountKopecks: number;
  /** Валюта заказа — возврат должен пройти в ней. */
  readonly currency: Currency;
  readonly reason: string;
  /** Кто инициировал возврат — контекст payments проверяет его право на возврат. */
  readonly requestedBy: Actor;
  /** Операция (возврат позиций); входит в ключ идемпотентности возврата. Без неё — отмена заказа. */
  readonly operation?: string;
}

export type RefundOutcome =
  | { ok: true; refundId: string; amountKopecks: number; currency: Currency; method: string }
  | { ok: false; reason: string };

export interface PaymentsGateway {
  refund(request: RefundRequest): Promise<RefundOutcome>;
}
