export interface Payments {
  pay(orderId: string, amount: number, cardToken: string): Promise<void>;
}
