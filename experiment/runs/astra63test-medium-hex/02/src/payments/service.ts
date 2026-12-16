import { check } from "../shared.js";
import type {
  PaymentGateway,
  PaymentInput,
  Payments,
  PaymentMethod,
  Refund,
} from "./ports.js";

export class PaymentService implements Payments {
  constructor(private gateways: Record<PaymentMethod, PaymentGateway>) {}

  async pay(
    id: number,
    amount: number,
    input: PaymentInput,
  ): Promise<PaymentMethod> {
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
    return method;
  }

  async refund(
    orderId: number,
    amountKopecks: number,
    method: PaymentMethod,
  ): Promise<Refund> {
    const id = await this.gateways[method].refund(orderId, amountKopecks);
    check(id, "refund_failed");
    return { id, method, amountKopecks };
  }
}
