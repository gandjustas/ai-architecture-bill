import { Currency } from '../../shared/kernel/money';
import { Region } from '../../shared/kernel/region';
import { Cart } from '../domain/Cart';
import { Order } from '../domain/Order';

export interface OrderRepository {
  save(order: Order): Promise<void>;
  /** forUpdate блокирует строку заказа до конца транзакции. */
  findById(id: string, options?: { forUpdate?: boolean }): Promise<Order | null>;
  findByCustomerId(customerId: string): Promise<Order[]>;
  /** Заказы региона доставки (регион в нормализованном виде). Новые первыми. */
  findByRegion(region: Region): Promise<Order[]>;
}

export interface CartRepository {
  /** Возвращает пустую корзину, если покупатель ещё ничего не добавлял. */
  findByCustomerId(customerId: string): Promise<Cart>;
  save(cart: Cart): Promise<void>;
}

/** Данные о товаре в терминах контекста orders. */
export interface ProductInfo {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  currency: Currency;
  available: number;
}

export interface ReservedLine {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  currency: Currency;
  quantity: number;
}

/**
 * Порт к каталогу. Принадлежит контексту orders, реализация (адаптер)
 * в orders/infrastructure обращается к публичному контракту catalog.
 */
export interface CatalogGateway {
  findProducts(productIds: string[]): Promise<ProductInfo[]>;
  reserve(items: { productId: string; quantity: number }[]): Promise<ReservedLine[]>;
  release(items: { productId: string; quantity: number }[]): Promise<void>;
}
