import { ForbiddenError, ValidationError } from '../../../shared/domain/errors';
import { Actor, Role, STAFF_ROLES } from '../../../shared/domain/ports';
import { RegisterUser, UserDto } from './RegisterUser';

/** Только администратор создаёт сотрудников (manager, support, admin). */
export class CreateStaffUser {
  constructor(private readonly register: RegisterUser) {}

  execute(actor: Actor, cmd: { email: string; password: string; role: Role; region: string }): Promise<UserDto> {
    if (actor.role !== 'admin') throw new ForbiddenError();
    if (!STAFF_ROLES.includes(cmd.role)) throw new ValidationError('role: допустимо manager, support, admin');
    return this.register.execute(cmd);
  }
}
