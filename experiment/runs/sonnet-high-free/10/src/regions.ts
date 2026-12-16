import { z } from 'zod';
import type { AuthUser } from './auth';

/**
 * Регионы. Регион сравнивается без учёта регистра и лишних пробелов: хранится в нормализованном виде.
 *
 * Правило доступа для менеджера, поддержки и администратора: они работают только с заказами (и
 * платежами по ним), у которых регион доставки совпадает с их собственным регионом. Если у сотрудника
 * регион не задан, ему не доступно ничего. Покупатель по-прежнему видит только свои заказы.
 */
export function normalizeRegion(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Регион пользователя (как его вводят при создании пользователя / смене региона). */
export const regionSchema = z
  .string()
  .transform(normalizeRegion)
  .pipe(z.string().min(2, 'Регион: не короче 2 символов').max(100));

/** Адрес доставки, который покупатель указывает при оформлении заказа. Регион доставки берётся из него. */
export const deliveryAddressSchema = z.object({
  region: z.string().trim().min(2).max(100),
  city: z.string().trim().min(1).max(100),
  street: z.string().trim().min(1).max(200), // улица, дом, квартира
  postalCode: z.string().trim().max(20).optional(),
});
export type DeliveryAddress = z.infer<typeof deliveryAddressSchema>;

/** Совпадает ли регион доставки заказа с регионом сотрудника. */
export function inUserRegion(user: Pick<AuthUser, 'region'>, deliveryRegion: string | null): boolean {
  return user.region !== null && deliveryRegion !== null && user.region === deliveryRegion;
}
