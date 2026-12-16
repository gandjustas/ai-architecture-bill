import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../../shared/domain/errors';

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

export class UserNotFoundError extends NotFoundError {
  constructor(userId: string) {
    super('user_not_found', 'User not found', { userId });
  }
}

export class UserManagementForbiddenError extends ForbiddenError {
  constructor() {
    super('forbidden', 'Only administrators can manage users');
  }
}

/** Администратор не может снять роль сам с себя — иначе можно остаться без администраторов. */
export class OwnRoleChangeError extends ConflictError {
  constructor() {
    super('cannot_change_own_role', 'Administrators cannot change their own role');
  }
}

/** Администратор не может сменить свой регион — иначе получил бы доступ к заказам любого региона. */
export class OwnRegionChangeError extends ConflictError {
  constructor() {
    super('cannot_change_own_region', 'Administrators cannot change their own region');
  }
}
