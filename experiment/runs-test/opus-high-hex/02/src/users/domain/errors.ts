import { ConflictError, UnauthorizedError } from '../../shared/domain/errors';

export class EmailAlreadyTakenError extends ConflictError {
  constructor(email: string) {
    super('email_taken', `User with email ${email} already exists`);
  }
}

export class InvalidCredentialsError extends UnauthorizedError {
  constructor() {
    super('invalid_credentials', 'Invalid email or password');
  }
}
