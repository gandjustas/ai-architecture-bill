import { assertPermission, type Principal } from '../../shared/application/Principal';
import type { Page, TransactionManager } from '../../shared/application/ports';
import { CannotChangeOwnRegionError, CannotChangeOwnRoleError, UserNotFoundError } from '../domain/errors';
import type { UserRepository } from '../domain/UserRepository';
import { toUserDto, type UserDto } from './dto';

/** Список пользователей для администратора (чтобы найти, кому назначить роль). */
export class ListUsers {
  constructor(private readonly users: UserRepository) {}

  async execute(principal: Principal, page: Page): Promise<UserDto[]> {
    assertPermission(principal, 'users.manage');
    return (await this.users.list(page)).map(toUserDto);
  }
}

/**
 * Назначение роли администратором: менеджер, поддержка, администратор или покупатель.
 * Новая роль действует сразу — AuthenticateToken берёт роль из базы, а не из токена.
 */
export class ChangeUserRole {
  constructor(
    private readonly users: UserRepository,
    private readonly tx: TransactionManager,
  ) {}

  async execute(principal: Principal, input: { userId: string; role: string }): Promise<UserDto> {
    assertPermission(principal, 'users.manage');
    if (input.userId === principal.userId) throw new CannotChangeOwnRoleError();
    return this.tx.runInTransaction(async () => {
      const user = await this.users.lockById(input.userId);
      if (!user) throw new UserNotFoundError(input.userId);
      user.changeRole(input.role);
      await this.users.update(user);
      return toUserDto(user);
    });
  }
}

/**
 * Назначение региона администратором (null — снять регион). Сотрудник видит и обрабатывает
 * заказы и платежи только своего региона; регион действует сразу (AuthenticateToken берёт его из базы).
 * Сменить регион самому себе нельзя: иначе администратор мог бы обойти региональное ограничение.
 */
export class ChangeUserRegion {
  constructor(
    private readonly users: UserRepository,
    private readonly tx: TransactionManager,
  ) {}

  async execute(principal: Principal, input: { userId: string; region: string | null }): Promise<UserDto> {
    assertPermission(principal, 'users.manage');
    if (input.userId === principal.userId) throw new CannotChangeOwnRegionError();
    return this.tx.runInTransaction(async () => {
      const user = await this.users.lockById(input.userId);
      if (!user) throw new UserNotFoundError(input.userId);
      user.changeRegion(input.region);
      await this.users.update(user);
      return toUserDto(user);
    });
  }
}
