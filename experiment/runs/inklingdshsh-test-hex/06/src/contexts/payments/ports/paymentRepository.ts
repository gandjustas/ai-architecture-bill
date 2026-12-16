import type { Payment, PaymentMethod, PaymentStatus } from '../domain/payment.js';
import type { Currency } from '../../../shared/currency.js';
import type { TransactionHandle } from '../../../shared/transaction.js';

/** Persistence port for the payments context. */
export interface PaymentsRepository {
  create(
    input: {
      orderId: string;
      amountKopecks: number;
      currency: Currency;
      method: PaymentMethod;
      status?: PaymentStatus;
      cardLast4?: string | null;
      providerRef?: string | null;
    },
    exec?: TransactionHandle,
  ): Promise<Payment>;
  updateStatus(
    id: string,
    status: PaymentStatus,
    fields?: { cardLast4?: string | null; providerRef?: string | null },
    exec?: TransactionHandle,
  ): Promise<Payment>;
  findById(id: string, exec?: TransactionHandle): Promise<Payment | null>;
  findByOrderId(orderId: string, exec?: TransactionHandle): Promise<Payment[]>;
}
