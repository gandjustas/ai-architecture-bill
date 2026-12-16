export type DomainErrorCode =
  | 'VALIDATION'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  /** A business rule forbids the operation for this data. */
  | 'BUSINESS_RULE';

export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export const validation = (msg: string) => new DomainError('VALIDATION', msg);
export const notFound = (msg: string) => new DomainError('NOT_FOUND', msg);
export const conflict = (msg: string) => new DomainError('CONFLICT', msg);
export const businessRule = (msg: string) => new DomainError('BUSINESS_RULE', msg);
export const forbidden = (msg: string) => new DomainError('FORBIDDEN', msg);
export const unauthorized = (msg: string) => new DomainError('UNAUTHORIZED', msg);
