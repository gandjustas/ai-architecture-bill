/**
 * HTTP error carrying a status code. Thrown by services and converted
 * to a JSON error response by the central error handler.
 */
export class HttpError extends Error {
  readonly status: number;
  readonly details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, message, details);
export const unauthorized = (message = 'Authentication required') => new HttpError(401, message);
export const forbidden = (message = 'Forbidden') => new HttpError(403, message);
export const notFound = (message = 'Not found') => new HttpError(404, message);
export const conflict = (message: string, details?: unknown) => new HttpError(409, message, details);
/** 402 Payment Required — the payment gateway refused the charge. */
export const paymentRequired = (message: string, details?: unknown) => new HttpError(402, message, details);
/** 422 Unprocessable Entity — the request is well-formed but violates a business rule. */
export const unprocessable = (message: string, details?: unknown) => new HttpError(422, message, details);
