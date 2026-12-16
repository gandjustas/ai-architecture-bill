import { ConflictError, NotFoundError, UnauthorizedError } from '../../shared/domain/errors';

export class EmailAlreadyRegisteredError extends ConflictError {
  constructor() {
    super('A user with this email is already registered', 'EMAIL_ALREADY_REGISTERED');
  }
}

export class InvalidCredentialsError extends UnauthorizedError {
  constructor() {
    super('Invalid email or password', 'INVALID_CREDENTIALS');
  }
}

export class UserNotFoundError extends NotFoundError {
  constructor(id: string) {
    super(`User ${id} not found`, 'USER_NOT_FOUND');
  }
}
