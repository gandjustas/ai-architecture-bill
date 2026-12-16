import type { PaymentGateway } from "../ports.js";

type CaptureRequest = {
  invoiceId: string;
  approvalToken: string;
  amount: { currency: "RUB"; value: string };
};

interface PayPalApi {
  capture(request: CaptureRequest): Promise<{ status: "COMPLETED" | "DENIED" }>;
}

export class StubPayPalApi implements PayPalApi {
  async capture({ approvalToken }: CaptureRequest) {
    return {
      status: approvalToken === "pp_success" ? "COMPLETED" : "DENIED",
    } as const;
  }
}

export class PayPalAdapter implements PaymentGateway {
  constructor(private api: PayPalApi) {}

  async charge(orderId: number, amountKopecks: number, token: string) {
    const digits = String(amountKopecks).padStart(3, "0");
    const result = await this.api.capture({
      invoiceId: String(orderId),
      approvalToken: token,
      amount: {
        currency: "RUB",
        value: digits.slice(0, -2) + "." + digits.slice(-2),
      },
    });
    return result.status === "COMPLETED";
  }
}
