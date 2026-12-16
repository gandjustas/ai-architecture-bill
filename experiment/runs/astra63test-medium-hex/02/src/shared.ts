export class Failure extends Error {}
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
