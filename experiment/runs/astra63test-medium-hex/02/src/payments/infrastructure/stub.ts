import type { PaymentGateway } from "../ports.js";
export class StubCardGateway implements PaymentGateway {
  async refund(orderId: number, amountKopecks: number) {
    return amountKopecks > 0 ? "card-refund-" + orderId : null;
  }
  async charge(_id: number, _amount: number, token: string) {
    return token === "tok_success";
  }
}
