type Checkout = {
  invoiceNumber: string;
  purchaseTotal: { currencyCode: 'RUB'; minorUnits: number };
};

type CaptureReceipt =
  | { status: 'COMPLETED'; captureId: string }
  | { status: 'DECLINED' | 'INVALID_APPROVAL' };

export interface PayPalApi {
  createCheckout(checkout: Checkout): Promise<{ checkoutId: string }>;
  captureCheckout(checkoutId: string, payer: { approvalId: string }): Promise<CaptureReceipt>;
}

export class StubPayPalApi implements PayPalApi {
  async createCheckout(checkout: Checkout): Promise<{ checkoutId: string }> {
    return { checkoutId: `pp-${checkout.invoiceNumber}` };
  }

  async captureCheckout(checkoutId: string, { approvalId }: { approvalId: string }): Promise<CaptureReceipt> {
    switch (approvalId) {
      case 'pp_approved':
        return { status: 'COMPLETED', captureId: `capture-${checkoutId}` };
      case 'pp_declined':
        return { status: 'DECLINED' };
      default:
        return { status: 'INVALID_APPROVAL' };
    }
  }
}
