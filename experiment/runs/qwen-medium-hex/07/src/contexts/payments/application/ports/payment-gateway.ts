import { Currency } from '../../../../shared/domain/money';
import { CardDetails } from '../../domain/payment';

export interface ChargeRequest {
  amountKopecks: number;
  currency: Currency;
  card: CardDetails;
}

export interface ChargeResult {
  approved: boolean;
  transactionId?: string;
  declineReason?: string;
}

export interface CardRefundRequest {
  transactionId: string;
  amountKopecks: number;
  currency: Currency;
}

export interface CardRefundResult {
  approved: boolean;
  declineReason?: string;
}

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
  refund(request: CardRefundRequest): Promise<CardRefundResult>;
}
