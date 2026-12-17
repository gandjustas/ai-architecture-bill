/** Shopping cart of a buyer (part of the "orders" bounded context). */

export interface CartItem {
  productId: string;
  quantity: number;
}

export interface Cart {
  userId: string;
  items: CartItem[];
}

export function emptyCart(userId: string): Cart {
  return { userId, items: [] };
}