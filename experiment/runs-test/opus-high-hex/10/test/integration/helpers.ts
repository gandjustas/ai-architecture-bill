import request from 'supertest';
import { buildContainer, type Container } from '../../src/bootstrap/container';
import { loadDotEnv } from '../../src/shared/infrastructure/env';

/** Регион по умолчанию: в нём администратор из конфигурации, сотрудники из registerWithRole и адрес DEFAULT_ADDRESS. */
export const HOME_REGION = 'RU-MOW';
export const ADMIN = { email: 'admin@test.local', password: 'admin-password-1', region: HOME_REGION };
/** Адрес доставки, который подставляется при оформлении заказа, если тест не указал свой. */
export const DEFAULT_ADDRESS = { region: HOME_REGION, city: 'Москва', street: 'Тверская, 1', postalCode: '125009' };

export function databaseUrl(): string {
  loadDotEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL must be set to run integration tests');
  return url;
}

/** Поднимает приложение на чистой схеме БД. */
export async function startTestApp(): Promise<Container> {
  const container = buildContainer({ databaseUrl: databaseUrl(), tokenSecret: 'test-secret', admin: ADMIN });
  await container.db.query('DROP SCHEMA IF EXISTS public CASCADE');
  await container.db.query('CREATE SCHEMA public');
  await container.init();
  return container;
}

export async function resetData(container: Container): Promise<void> {
  await container.db.query('TRUNCATE users, products, cart_items, orders, order_items, order_payments, order_refunds, order_returns, order_return_items, payments, refunds, notifications');
  container.mailer.sent.length = 0;
  await container.init();
}

export class Client {
  constructor(
    private readonly container: Container,
    readonly token: string,
    readonly userId: string,
  ) {}

  get(path: string) {
    return request(this.container.app).get(path).set('Authorization', `Bearer ${this.token}`);
  }

  post(path: string, body?: object) {
    // Адрес доставки обязателен при оформлении; тестам, которым он не важен, подставляем адрес по умолчанию.
    const payload = path === '/orders' && !(body && 'deliveryAddress' in body) ? { deliveryAddress: DEFAULT_ADDRESS, ...body } : body;
    return request(this.container.app).post(path).set('Authorization', `Bearer ${this.token}`).send(payload ?? {});
  }

  put(path: string, body: object) {
    return request(this.container.app).put(path).set('Authorization', `Bearer ${this.token}`).send(body);
  }

  patch(path: string, body: object) {
    return request(this.container.app).patch(path).set('Authorization', `Bearer ${this.token}`).send(body);
  }

  delete(path: string) {
    return request(this.container.app).delete(path).set('Authorization', `Bearer ${this.token}`);
  }
}

export async function login(container: Container, email: string, password: string): Promise<Client> {
  const res = await request(container.app).post('/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return new Client(container, res.body.token, res.body.user.id);
}

export async function registerCustomer(container: Container, email: string): Promise<Client> {
  const password = 'customer-password';
  const res = await request(container.app).post('/auth/register').send({ email, password, name: email.split('@')[0] });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return login(container, email, password);
}

export const VALID_CARD = { cardNumber: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123', cardHolder: 'IVAN IVANOV' };
export const DECLINED_CARD = { ...VALID_CARD, cardNumber: '4000000000000002' };

/** Регистрирует пользователя и назначает ему роль и регион от имени администратора. */
export async function registerWithRole(
  container: Container,
  admin: Client,
  email: string,
  role: string,
  region: string = HOME_REGION,
): Promise<Client> {
  const user = await registerCustomer(container, email);
  const res = await admin.put(`/users/${user.userId}/role`, { role });
  if (res.status !== 200) throw new Error(`role change failed: ${res.status} ${JSON.stringify(res.body)}`);
  const reg = await admin.put(`/users/${user.userId}/region`, { region });
  if (reg.status !== 200) throw new Error(`region change failed: ${reg.status} ${JSON.stringify(reg.body)}`);
  return user; // роль и регион читаются из БД при каждом запросе — перелогиниваться не нужно
}
