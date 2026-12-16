export interface CardPayments {
  pay(orderId: string, amountKopecks: number, cardToken: string): Promise<void>;
}
