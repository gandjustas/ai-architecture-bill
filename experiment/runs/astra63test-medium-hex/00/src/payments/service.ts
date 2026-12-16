import { check } from "../shared.js";
import type { CardGateway, Payments } from "./ports.js";
export class CardPayments implements Payments {
  constructor(private gateway: CardGateway) {}
  async pay(id: number, amount: number, token: unknown) {
    check(typeof token === "string" && token.length > 0 && token.length <= 128);
    check(await this.gateway.charge(id, amount, token), "payment_declined");
  }
}
