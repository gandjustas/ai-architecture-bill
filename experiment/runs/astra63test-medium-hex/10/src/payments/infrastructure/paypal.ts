import { decimalValue, type Currency, type Money } from "../../money.js";
import type { PaymentGateway } from "../ports.js";

type CaptureRequest = {
  invoiceId: string;
  approvalToken: string;
  amount: { currency: Currency; value: string };
};

type Invoice = Pick<CaptureRequest, "invoiceId" | "amount">;
type RefundRequest = Invoice & { reason: string; requestId?: string };
interface PayPalApi {
  refundInvoice(
    request: RefundRequest,
  ): Promise<{ status: "REFUNDED"; reference: string } | { status: "DENIED" }>;
  capture(request: CaptureRequest): Promise<{ status: "COMPLETED" | "DENIED" }>;
}

export class StubPayPalApi implements PayPalApi {
  async refundInvoice({ invoiceId, requestId }: RefundRequest) {
    return {
      status: "REFUNDED",
      reference: "paypal-refund-" + (requestId ?? invoiceId),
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

  private invoice(paymentId: string, amount: Money): Invoice {
    return {
      invoiceId: String(paymentId),
      amount: {
        currency: amount.currency,
        value: decimalValue(amount),
      },
    };
  }
  async refund(paymentId: string, amount: Money, reason: string, sequence = 1) {
    const result = await this.api.refundInvoice({
      ...this.invoice(paymentId, amount),
      ...(sequence > 1 ? { requestId: paymentId + "-r" + sequence } : {}),
      reason,
    });
    return result.status === "REFUNDED" ? result.reference : null;
  }
  async charge(paymentId: string, amount: Money, token: string) {
    const result = await this.api.capture({
      ...this.invoice(paymentId, amount),
      approvalToken: token,
    });
    return result.status === "COMPLETED";
  }
}
