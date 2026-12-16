import { check } from "../shared.js";
import type { PaymentGateway, PaymentInput, Payments } from "./ports.js";

export class PaymentService implements Payments {
  constructor(private gateways: Record<"card" | "paypal", PaymentGateway>) {}

  async pay(id: number, amount: number, input: PaymentInput) {
    const { method = "card", cardToken, paypalToken } = input;
    check(method === "card" || method === "paypal");
    check(
      method === "card" ? paypalToken === undefined : cardToken === undefined,
    );
    const token = method === "card" ? cardToken : paypalToken;
    check(
      typeof token === "string" &&
        token.trim().length > 0 &&
        token.length <= 128,
    );
    check(
      await this.gateways[method].charge(id, amount, token),
      "payment_declined",
    );
  }
}
