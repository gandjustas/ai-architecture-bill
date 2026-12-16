import type { Money } from "../../money.js";
import type { PaymentGateway } from "../ports.js";
export class StubCardGateway implements PaymentGateway {
  async refund(orderId: number, amount: Money, reason: string) {
    return amount.amountKopecks > 0 && reason ? "card-refund-" + orderId : null;
  }
  async charge(_id: number, amount: Money, token: string) {
    return amount.amountKopecks > 0 && token === "tok_success";
  }
}
