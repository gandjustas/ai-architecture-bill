import { check } from "../shared.js";
import type { Money } from "../money.js";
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
    id: string,
    amount: Money,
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
    paymentId: string,
    amount: Money,
    method: PaymentMethod,
    reason: string,
    sequence = 1,
  ): Promise<Refund> {
    const id = await this.gateways[method].refund(
      paymentId,
      amount,
      reason,
      sequence,
    );
    check(id, "refund_failed");
    return { id, method, ...amount, reason };
  }
}
