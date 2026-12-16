import type { CardGateway } from "../ports.js";
export class StubGateway implements CardGateway {
  async charge(_id: number, _amount: number, token: string) {
    return token === "tok_success";
  }
}
