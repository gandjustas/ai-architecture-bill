/**
 * Port declared by the payments context; implemented by the orders context.
 * Lets the payments context answer "which region does this order belong to"
 * without reaching into the orders repository directly.
 */
export interface OrderRegionLookup {
  /** Delivery region of an order — null when the order does not exist. */
  regionOf(orderId: string): Promise<string | null>;
}
