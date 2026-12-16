export interface CardGateway {
  charge(
    orderId: number,
    amountKopecks: number,
    cardToken: string,
  ): Promise<boolean>;
}
export interface Payments {
  pay(
    orderId: number,
    amountKopecks: number,
    cardToken: unknown,
  ): Promise<void>;
}
