import { UsersApi } from '../../users/public-api';
import { Contact, ContactDirectory } from '../application/ports';

/** Адаптер порта ContactDirectory: единственное место notifications, которое знает о users. */
export class UsersContactDirectory implements ContactDirectory {
  constructor(private readonly users: UsersApi) {}

  async findContact(customerId: string): Promise<Contact | null> {
    const contact = await this.users.getContact(customerId);
    return contact ? { email: contact.email, name: contact.name } : null;
  }
}
