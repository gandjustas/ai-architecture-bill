import type { Money } from "../money.js";
export type PaymentMethod = "card" | "paypal";
export type Refund = Money & {
  id: string;
  method: PaymentMethod;
  reason: string;
};
export interface PaymentGateway {
  refund(
    orderId: number,
    amount: Money,
    reason: string,
  ): Promise<string | null>;
  charge(orderId: number, amount: Money, token: string): Promise<boolean>;
}
export type PaymentInput = {
  method?: unknown;
  cardToken?: unknown;
  paypalToken?: unknown;
};
export interface Payments {
  pay(
    orderId: number,
    amount: Money,
    input: PaymentInput,
  ): Promise<PaymentMethod>;
  refund(
    orderId: number,
    amount: Money,
    method: PaymentMethod,
    reason: string,
  ): Promise<Refund>;
}
