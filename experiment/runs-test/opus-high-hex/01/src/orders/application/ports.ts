/**
 * Исходящий порт контекста orders к каталогу. Контекст orders сам описывает,
 * что ему нужно; адаптер к контексту catalog собирается в composition root.
 */
export interface CatalogProduct {
  readonly id: string;
  readonly name: string;
  readonly priceKopecks: number;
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
