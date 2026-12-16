import { badRequest, forbidden } from "./errors";
import { AuthUser } from "./auth";

/** Нормализация региона: trim, схлопывание пробелов, нижний регистр — для сравнения регионов. */
export function normalizeRegion(v: unknown, name = "region"): string {
  if (typeof v !== "string") throw badRequest(`${name} обязателен`);
  const r = v.trim().replace(/\s+/g, " ").toLowerCase();
  if (!r || r.length > 100) throw badRequest(`${name}: 1–100 символов`);
  return r;
}

export interface DeliveryAddress {
  region: string;
  city: string;
  street: string;
  building?: string;
  apartment?: string;
  postalCode?: string;
}

/** Адрес доставки: region, city, street обязательны; регион заказа берётся из address.region. */
export function parseDeliveryAddress(v: any): { address: DeliveryAddress; region: string } {
  if (!v || typeof v !== "object") throw badRequest("Нужен deliveryAddress {region, city, street, ...}");
  const str = (x: unknown, name: string, required: boolean): string | undefined => {
    if (x === undefined || x === null || x === "") {
      if (required) throw badRequest(`deliveryAddress.${name} обязателен`);
      return undefined;
    }
    if (typeof x !== "string" || x.trim().length > 200) throw badRequest(`deliveryAddress.${name} некорректен`);
    return x.trim();
  };
  const region = normalizeRegion(v.region, "deliveryAddress.region");
  const address: DeliveryAddress = {
    region,
    city: str(v.city, "city", true)!,
    street: str(v.street, "street", true)!,
    building: str(v.building, "building", false),
    apartment: str(v.apartment, "apartment", false),
    postalCode: str(v.postalCode, "postalCode", false),
  };
  return { address, region };
}

/** Регион сотрудника; у сотрудника без региона нет доступа к региональным данным. */
export function staffRegion(user: AuthUser): string {
  if (!user.region) throw forbidden("Для вашей учётной записи не задан регион");
  return user.region;
}
