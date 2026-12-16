export class Failure extends Error {}
export function regionName(value: unknown): string {
  check(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.trim().length <= 200 &&
      !value.includes("\0"),
  );
  return value.trim().normalize("NFC");
}
export function check(
  condition: unknown,
  code = "invalid_input",
): asserts condition {
  if (!condition) throw new Failure(code);
}
export function integer(n: unknown, min = 1): asserts n is number {
  check(
    typeof n === "number" && Number.isInteger(n) && n >= min && n <= 2147483647,
  );
}
