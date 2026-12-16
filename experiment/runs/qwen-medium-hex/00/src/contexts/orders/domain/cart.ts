import { NotFoundError, ValidationError } from '../../../shared/domain/errors';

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

function assertValidQuantity(quantity: number): void {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new ValidationError('Quantity must be a positive integer');
  }
}

export function setItemQuantity(cart: Cart, productId: string, quantity: number): Cart {
  assertValidQuantity(quantity);
  const rest = cart.items.filter((item) => item.productId !== productId);
  return { userId: cart.userId, items: [...rest, { productId, quantity }] };
}

export function removeItem(cart: Cart, productId: string): Cart {
  if (!cart.items.some((item) => item.productId === productId)) {
    throw new NotFoundError('Product is not in the cart');
  }
  return {
    userId: cart.userId,
    items: cart.items.filter((item) => item.productId !== productId),
  };
}
