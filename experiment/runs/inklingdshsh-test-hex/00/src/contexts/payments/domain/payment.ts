export const PAYMENT_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface Payment {
  id: string;
  orderId: string;
  /** Amount charged in kopecks. */
  amountKopecks: number;
  status: PaymentStatus;
  /** Last 4 digits of the card used (display only). */
  cardLast4: string | null;
  providerRef: string | null;
  createdAt: Date;
  updatedAt: Date;
}
