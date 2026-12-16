import type { PaymentGateway } from "../ports.js";
export class StubCardGateway implements PaymentGateway {
  async charge(_id: number, _amount: number, token: string) {
    return token === "tok_success";
  }
}
