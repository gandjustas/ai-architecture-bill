export interface CardCharge {
  orderId: string;
  amountKopecks: number;
  cardToken: string;
}

export type ChargeResult = { approved: true; reference: string } | { approved: false };

export interface CardGateway {
  charge(input: CardCharge): Promise<ChargeResult>;
}

export interface CardPayments {
  charge(input: CardCharge): Promise<string>;
}
