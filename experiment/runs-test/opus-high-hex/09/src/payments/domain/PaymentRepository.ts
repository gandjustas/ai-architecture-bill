import type { Region } from '../../shared/domain/region';
import type { Payment, PaymentMethod, PaymentStatus } from './Payment';

export interface PaymentFilter {
  /** Область видимости: платежи плательщика и (если задан регион) все платежи по заказам региона. */
  readonly visibleTo: { readonly payerId: string; readonly region: Region | null };
  readonly orderId?: string;
  readonly status?: PaymentStatus;
  readonly method?: PaymentMethod;
}

export interface PaymentRepository {
  findById(id: string): Promise<Payment | null>;
  /** Загружает платёж с блокировкой строки до конца текущей транзакции. */
  findByIdForUpdate(id: string): Promise<Payment | null>;
  listByOrder(orderId: string): Promise<Payment[]>;
  /** Платежи по фильтру, новые первыми. */
  list(filter: PaymentFilter, limit: number): Promise<Payment[]>;
  save(payment: Payment): Promise<void>;
}
