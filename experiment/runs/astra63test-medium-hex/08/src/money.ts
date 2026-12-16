export type Currency = "RUB" | "USD" | "EUR";
export type Money = Readonly<{ amountKopecks: number; currency: Currency }>;

export function decimalValue({ amountKopecks }: Money): string {
  const digits = String(amountKopecks).padStart(3, "0");
  return digits.slice(0, -2) + "." + digits.slice(-2);
}
