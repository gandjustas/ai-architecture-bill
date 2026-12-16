import { isAdmin, type Actor } from '../../shared/domain/Actor';
import { OwnRegionChangeError, OwnRoleChangeError, UserManagementForbiddenError, UserNotFoundError } from '../domain/errors';
import { parseRole } from '../domain/User';
import type { UserRepository } from '../domain/UserRepository';
import { toUserDto, type UserDto } from './dto';

/** Администратор назначает пользователю роль: customer, manager, support или admin. */
export class ChangeUserRole {
  constructor(private readonly users: UserRepository) {}

  async execute(actor: Actor, userId: string, role: string): Promise<UserDto> {
    if (!isAdmin(actor)) throw new UserManagementForbiddenError();
    const newRole = parseRole(role);
    if (userId === actor.userId) throw new OwnRoleChangeError();
    const user = await this.users.findById(userId);
    if (!user) throw new UserNotFoundError(userId);
    user.changeRole(newRole);
    await this.users.save(user);
    return toUserDto(user);
  }
}

/** Администратор назначает пользователю регион (для персонала — зону ответственности). Свой — нельзя. */
export class ChangeUserRegion {
  constructor(private readonly users: UserRepository) {}

  async execute(actor: Actor, userId: string, region: string): Promise<UserDto> {
    if (!isAdmin(actor)) throw new UserManagementForbiddenError();
    if (userId === actor.userId) throw new OwnRegionChangeError();
    const user = await this.users.findById(userId);
    if (!user) throw new UserNotFoundError(userId);
    user.changeRegion(region);
    await this.users.save(user);
    return toUserDto(user);
  }
}

export class ListUsers {
  constructor(private readonly users: UserRepository) {}

  async execute(actor: Actor): Promise<UserDto[]> {
    if (!isAdmin(actor)) throw new UserManagementForbiddenError();
    return (await this.users.list()).map(toUserDto);
  }
}
