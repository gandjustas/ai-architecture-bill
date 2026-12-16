export type PaymentMethod = "card" | "paypal";
export type Refund = {
  id: string;
  method: PaymentMethod;
  amountKopecks: number;
};
export interface PaymentGateway {
  refund(orderId: number, amountKopecks: number): Promise<string | null>;
  charge(
    orderId: number,
    amountKopecks: number,
    token: string,
  ): Promise<boolean>;
}
export type PaymentInput = {
  method?: unknown;
  cardToken?: unknown;
  paypalToken?: unknown;
};
export interface Payments {
  pay(
    orderId: number,
    amountKopecks: number,
    input: PaymentInput,
  ): Promise<PaymentMethod>;
  refund(
    orderId: number,
    amountKopecks: number,
    method: PaymentMethod,
  ): Promise<Refund>;
}
