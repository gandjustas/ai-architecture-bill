import { CardDetails } from '../../domain/payment';

export interface ChargeRequest {
  amountKopecks: number;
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
}

export interface CardRefundResult {
  approved: boolean;
  declineReason?: string;
}

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
  refund(request: CardRefundRequest): Promise<CardRefundResult>;
}
