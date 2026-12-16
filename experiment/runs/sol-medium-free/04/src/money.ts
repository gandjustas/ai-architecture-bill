import { invalid } from "./http";

export type Currency = "RUB" | "USD" | "EUR";

export interface Money {
  currency: Currency;
  amountMinor: string;
}

export function readCurrency(value: unknown): Currency {
  if (value === "RUB" || value === "USD" || value === "EUR") return value;
  return invalid("currency must be RUB, USD or EUR");
}
