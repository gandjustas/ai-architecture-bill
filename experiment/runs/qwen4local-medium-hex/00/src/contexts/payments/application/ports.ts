import { Payment } from '../domain/payment';

/**
 * bounded context: payments — порты.
 * Реализации: репозиторий (PostgreSQL) и платёжный шлюз (заглушка) — в infrastructure.
 */

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  findById(id: string): Promise<Payment | null>;
  findByOrderId(orderId: string): Promise<Payment[]>;
}

export interface GatewayChargeInput {
  orderId: string;
  amountKopecks: number;
  cardNumber: string;
}

export interface GatewayChargeResult {
  success: boolean;
  reason?: string;
}

/** Внешний платёжный шлюз. В тестовой среде используется заглушка. */
export interface PaymentGateway {
  charge(input: GatewayChargeInput): Promise<GatewayChargeResult>;
}
