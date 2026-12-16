export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const badRequest = (m: string) => new HttpError(400, m);
export const unauthorized = (m = "Требуется авторизация") => new HttpError(401, m);
export const forbidden = (m = "Недостаточно прав") => new HttpError(403, m);
export const notFound = (m = "Не найдено") => new HttpError(404, m);
export const conflict = (m: string) => new HttpError(409, m);

/** Положительное целое из произвольного значения, иначе ошибка 400. */
export function intField(v: unknown, name: string, min = 0): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min) {
    throw badRequest(`Поле ${name} должно быть целым числом >= ${min}`);
  }
  return v;
}

export function idParam(v: unknown): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw badRequest("Некорректный идентификатор");
  return n;
}
