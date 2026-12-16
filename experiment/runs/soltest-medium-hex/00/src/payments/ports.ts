export type CardCharge = { orderId: string; amountKopecks: number; cardToken: string };
export type Payment = { orderId: string; amountKopecks: number; reference: string };

export interface CardGateway {
  charge(input: CardCharge): Promise<string | null>;
}

export interface PaymentsRepository {
  insert(payment: Payment): Promise<void>;
}
