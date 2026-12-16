import type { Money } from "../money.js";
export type PaymentMethod = "card" | "paypal";
export type Payment = Money & {
  id: string;
  method: PaymentMethod | null;
  refund: Refund | null;
  refunds?: Refund[];
};
export type Refund = Money & {
  id: string;
  method: PaymentMethod;
  reason: string;
};
export interface PaymentGateway {
  refund(
    paymentId: string,
    amount: Money,
    reason: string,
    sequence?: number,
  ): Promise<string | null>;
  charge(paymentId: string, amount: Money, token: string): Promise<boolean>;
}
export type PaymentInput = {
  amountKopecks?: unknown;
  method?: unknown;
  cardToken?: unknown;
  paypalToken?: unknown;
};
export interface Payments {
  pay(
    paymentId: string,
    amount: Money,
    input: PaymentInput,
  ): Promise<PaymentMethod>;
  refund(
    paymentId: string,
    amount: Money,
    method: PaymentMethod,
    reason: string,
    sequence?: number,
  ): Promise<Refund>;
}
