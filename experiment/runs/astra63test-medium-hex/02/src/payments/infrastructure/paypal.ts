import type { PaymentGateway } from "../ports.js";

type CaptureRequest = {
  invoiceId: string;
  approvalToken: string;
  amount: { currency: "RUB"; value: string };
};

type RefundRequest = Pick<CaptureRequest, "invoiceId" | "amount">;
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

  private invoice(orderId: number, amountKopecks: number): RefundRequest {
    const digits = String(amountKopecks).padStart(3, "0");
    return {
      invoiceId: String(orderId),
      amount: {
        currency: "RUB",
        value: digits.slice(0, -2) + "." + digits.slice(-2),
      },
    };
  }
  async refund(orderId: number, amountKopecks: number) {
    const result = await this.api.refundInvoice(
      this.invoice(orderId, amountKopecks),
    );
    return result.status === "REFUNDED" ? result.reference : null;
  }
  async charge(orderId: number, amountKopecks: number, token: string) {
    const result = await this.api.capture({
      ...this.invoice(orderId, amountKopecks),
      approvalToken: token,
    });
    return result.status === "COMPLETED";
  }
}
