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

/** Администратор не может сменить роль сам себе — иначе система может остаться без администратора. */
export class CannotChangeOwnRoleError extends ConflictError {
  constructor() {
    super('You cannot change your own role', 'CANNOT_CHANGE_OWN_ROLE');
  }
}

/** Регион ограничивает доступ сотрудника к заказам и платежам, поэтому сменить его самому себе нельзя. */
export class CannotChangeOwnRegionError extends ConflictError {
  constructor() {
    super('You cannot change your own region', 'CANNOT_CHANGE_OWN_REGION');
  }
}

export class UserNotFoundError extends NotFoundError {
  constructor(id: string) {
    super(`User ${id} not found`, 'USER_NOT_FOUND');
  }
}
