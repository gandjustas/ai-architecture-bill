import { decimalValue, type Currency, type Money } from "../../money.js";
import type { PaymentGateway } from "../ports.js";

type CaptureRequest = {
  invoiceId: string;
  approvalToken: string;
  amount: { currency: Currency; value: string };
};

type Invoice = Pick<CaptureRequest, "invoiceId" | "amount">;
type RefundRequest = Invoice & { reason: string };
interface PayPalApi {
  refundInvoice(
    request: RefundRequest,
  ): Promise<{ status: "REFUNDED"; reference: string } | { status: "DENIED" }>;
  capture(request: CaptureRequest): Promise<{ status: "COMPLETED" | "DENIED" }>;
}

export class StubPayPalApi implements PayPalApi {
  async refundInvoice({ invoiceId }: RefundRequest) {
    return {
      status: "REFUNDED",
      reference: "paypal-refund-" + invoiceId,
    } as const;
  }
  async capture({ approvalToken }: CaptureRequest) {
    return {
      status: approvalToken === "pp_success" ? "COMPLETED" : "DENIED",
    } as const;
  }
}

export class PayPalAdapter implements PaymentGateway {
  constructor(private api: PayPalApi) {}

  private invoice(orderId: number, amount: Money): Invoice {
    return {
      invoiceId: String(orderId),
      amount: {
        currency: amount.currency,
        value: decimalValue(amount),
      },
    };
  }
  async refund(orderId: number, amount: Money, reason: string) {
    const result = await this.api.refundInvoice({
      ...this.invoice(orderId, amount),
      reason,
    });
    return result.status === "REFUNDED" ? result.reference : null;
  }
  async charge(orderId: number, amount: Money, token: string) {
    const result = await this.api.capture({
      ...this.invoice(orderId, amount),
      approvalToken: token,
    });
    return result.status === "COMPLETED";
  }
}
