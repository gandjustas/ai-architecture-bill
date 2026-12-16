import { Failure } from '../shared/domain'
export interface CardGateway {
  charge(orderId: string, amountKopecks: number, cardToken: string): Promise<boolean>
}
export interface OrderPayment {
  pay(orderId: string, amountKopecks: number, cardToken: string): Promise<void>
}
export class Payments implements OrderPayment {
  constructor(private gateway: CardGateway) {}
  async pay(orderId: string, amountKopecks: number, cardToken: string) {
    if (!await this.gateway.charge(orderId, amountKopecks, cardToken))
      throw new Failure('declined','Card declined')
  }
}
