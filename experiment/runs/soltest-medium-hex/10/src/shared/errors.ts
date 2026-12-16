export type ErrorCode =
  | 'INVALID_INPUT'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'EMAIL_TAKEN'
  | 'EMPTY_CART'
  | 'INSUFFICIENT_STOCK'
  | 'MIXED_CURRENCIES'
  | 'ORDER_STATE'
  | 'ORDER_BELOW_PAYMENT_MINIMUM'
  | 'PAYMENT_EXCEEDS_BALANCE'
  | 'REFUND_EXCEEDS_PAID'
  | 'RETURN_QUANTITY_EXCEEDED'
  | 'PAYMENT_DECLINED';

export class AppError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = 'AppError';
  }
}
