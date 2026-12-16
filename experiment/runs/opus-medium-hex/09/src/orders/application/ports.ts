import { Money } from '../../shared/domain/money';
import { Region } from '../../shared/domain/region';
import { Cart, CartItem } from '../domain/cart';
import { Order } from '../domain/order';

export interface LockOptions {
  /** Заблокировать запись до конца текущей транзакции. */
  forUpdate?: boolean;
}

/** Порт хранилища корзин. Отсутствующая корзина возвращается пустой. */
export interface CartRepository {
  get(customerId: string, options?: LockOptions): Promise<Cart>;
  save(cart: Cart): Promise<void>;
}

/** Порт хранилища заказов. */
export interface OrderRepository {
  findById(id: string, options?: LockOptions): Promise<Order | null>;
  listByCustomer(customerId: string): Promise<Order[]>;
  /** Заказы с регионом доставки region — для персонала этого региона. */
  listByDeliveryRegion(region: Region): Promise<Order[]>;
  save(order: Order): Promise<void>;
}

/** То, что контексту orders нужно знать о товаре. */
export interface CatalogProduct {
  productId: string;
  name: string;
  price: Money;
  stock: number;
}

export interface ReservedProduct {
  productId: string;
  name: string;
  unitPrice: Money;
  quantity: number;
}

/**
 * Исходящий порт к каталогу (anti-corruption layer).
 * Orders определяет нужный ему интерфейс сам; адаптер переводит его в контракт catalog.
 */
export interface CatalogGateway {
  findProducts(productIds: readonly string[]): Promise<CatalogProduct[]>;
  reserve(items: readonly CartItem[]): Promise<ReservedProduct[]>;
  release(items: readonly CartItem[]): Promise<void>;
}
