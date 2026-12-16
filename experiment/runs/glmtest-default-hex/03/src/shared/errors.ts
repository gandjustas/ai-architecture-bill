/**
 * Shared kernel: application-level errors mapped to HTTP statuses in the
 * presentation layer. Domain and application layers throw these; they do not
 * depend on any framework.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string = 'app_error',
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super(400, message, 'validation_error');
  }
}

export class UnauthorizedError extends AppError {
  constructor(message: string) {
    super(401, message, 'unauthorized');
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string) {
    super(403, message, 'forbidden');
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super(404, message, 'not_found');
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(409, message, 'conflict');
  }
}
