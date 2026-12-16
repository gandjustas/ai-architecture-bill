import type { Money } from "../../money.js";
import type { PaymentGateway } from "../ports.js";
export class StubCardGateway implements PaymentGateway {
  async refund(paymentId: string, amount: Money, reason: string, sequence = 1) {
    return amount.amountKopecks > 0 && reason
      ? "card-refund-" + paymentId + (sequence === 1 ? "" : "-r" + sequence)
      : null;
  }
  async charge(_id: string, amount: Money, token: string) {
    return amount.amountKopecks > 0 && token === "tok_success";
  }
}
