/**
 * Business-level error shared by all bounded contexts.
 * `kind` is a transport-agnostic category; the HTTP adapter maps it to a status code.
 */
export type ErrorKind =
  | 'validation'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict';

export class DomainError extends Error {
  constructor(
    readonly kind: ErrorKind,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export const validationError = (code: string, message: string) =>
  new DomainError('validation', code, message);
export const unauthenticatedError = (code: string, message: string) =>
  new DomainError('unauthenticated', code, message);
export const forbiddenError = (code: string, message: string) =>
  new DomainError('forbidden', code, message);
export const notFoundError = (code: string, message: string) =>
  new DomainError('not_found', code, message);
export const conflictError = (code: string, message: string) =>
  new DomainError('conflict', code, message);
