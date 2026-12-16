import { UsersApi } from '../../users/application/public-api';
import { CustomerNotifier } from '../application/ports/ports';

/** Заглушка отправки уведомлений: «письмо» пишется в лог. Адрес берётся из публичного API users. */
export class StubCustomerNotifier implements CustomerNotifier {
  constructor(private readonly users: UsersApi) {}

  async notify(userId: string, subject: string, message: string): Promise<void> {
    const email = await this.users.getEmail(userId);
    console.log(`[notification stub] to=${email ?? userId} subject="${subject}" body="${message}"`);
  }
}
