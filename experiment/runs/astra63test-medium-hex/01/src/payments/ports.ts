export interface PaymentGateway {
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
  ): Promise<void>;
}
