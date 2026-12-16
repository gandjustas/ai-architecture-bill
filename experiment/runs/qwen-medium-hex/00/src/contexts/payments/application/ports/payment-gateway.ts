import { CardDetails } from '../../domain/payment';

export interface ChargeRequest {
  amountKopecks: number;
  card: CardDetails;
}

export interface ChargeResult {
  approved: boolean;
  declineReason?: string;
}

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}
