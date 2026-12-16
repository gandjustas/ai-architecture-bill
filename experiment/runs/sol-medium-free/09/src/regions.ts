import { invalid, objectBody } from "./http";

export interface ShippingAddress {
  region: string;
  line1: string;
}

export function readRegion(value: unknown): string {
  if (typeof value !== "string") invalid("region is required");
  const region = value.trim().replace(/\s+/gu, " ").toLowerCase().normalize("NFC");
  if (!region || region.length > 100 || region.includes("\0")) {
    invalid("region must contain between 1 and 100 characters without null bytes");
  }
  return region;
}

export function readShippingAddress(value: unknown): ShippingAddress {
  if (value === undefined) invalid("shipping_address is required");
  const { region, line1 } = objectBody(value);
  if (typeof line1 !== "string" || !line1.trim() || line1.includes("\0")) {
    invalid("shipping_address.line1 must be a non-empty address");
  }
  return { region: readRegion(region), line1: line1.trim() };
}
