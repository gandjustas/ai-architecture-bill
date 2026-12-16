import { Currency } from '../../../shared/domain/currency';
import { Cart } from '../../domain/Cart';
import { Order } from '../../domain/Order';

export interface CartRepository {
  get(userId: string): Promise<Cart>;
  save(cart: Cart): Promise<void>;
}

export interface OrderRepository {
  insert(order: Order): Promise<void>;
  update(order: Order): Promise<void>;
  findById(id: string): Promise<Order | null>;
  /** С блокировкой строки на время транзакции. */
  findByIdForUpdate(id: string): Promise<Order | null>;
  findByUser(userId: string): Promise<Order[]>;
  /** Заказы региона доставки плюс собственные заказы пользователя. */
  findForStaff(userId: string, region: string): Promise<Order[]>;
}

/** Порт к контексту catalog (адаптер — в orders/infrastructure). */
export interface ProductSnapshot { id: string; name: string; priceKopecks: number; currency: Currency; }
export interface CatalogPort {
  getProducts(ids: string[]): Promise<ProductSnapshot[]>;
  reserve(items: { productId: string; quantity: number }[]): Promise<void>;
  release(items: { productId: string; quantity: number }[]): Promise<void>;
}

/** Уведомление покупателя (адаптер — заглушка в инфраструктуре). */
export interface CustomerNotifier {
  notify(userId: string, subject: string, message: string): Promise<void>;
}
