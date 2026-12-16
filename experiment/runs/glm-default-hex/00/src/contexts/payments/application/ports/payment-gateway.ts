import { Kopecks } from '../../../../shared/domain/money';

/**
 * Port: external payment provider (acquiring). The domain/application layers
 * know nothing about HTTP or SDK details of the real provider.
 */

export type CardDetails = {
  number: string;
  expMonth: number;
  expYear: number;
  cvv: string;
};

export type ChargeInput = {
  orderId: string;
  amountKopecks: Kopecks;
  card: CardDetails;
};

export type ChargeOutcome = {
  transactionId: string;
  cardLast4: string;
};

export interface PaymentGateway {
  /** Throws InvalidCardError (malformed data) or PaymentDeclinedError (declined). */
  charge(input: ChargeInput): Promise<ChargeOutcome>;
}
