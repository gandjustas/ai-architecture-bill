import { requireInteger } from '../../shared/kernel/validation';

export type PaymentStatus = 'approved' | 'declined';

export interface PaymentProps {
  readonly id: string;
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly status: PaymentStatus;
  readonly cardLast4: string;
  readonly declineReason: string | null;
  readonly createdAt: Date;
}

export class Payment {
  private constructor(readonly props: PaymentProps) {}

  static record(props: PaymentProps): Payment {
    requireInteger(props.amountKopecks, 'amountKopecks', { min: 1 });
    return new Payment(props);
  }

  get id(): string {
    return this.props.id;
  }
  get orderId(): string {
    return this.props.orderId;
  }
  get amountKopecks(): number {
    return this.props.amountKopecks;
  }
  get status(): PaymentStatus {
    return this.props.status;
  }
  get cardLast4(): string {
    return this.props.cardLast4;
  }
  get declineReason(): string | null {
    return this.props.declineReason;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }
  get approved(): boolean {
    return this.props.status === 'approved';
  }
}
