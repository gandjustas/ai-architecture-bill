export type Currency = "RUB" | "USD" | "EUR";

export function isCurrency(value: unknown): value is Currency {
  return value === "RUB" || value === "USD" || value === "EUR";
}

export function formatMinorUnits(amount: bigint) {
  return amount / 100n + "." + (amount % 100n).toString().padStart(2, "0");
}
