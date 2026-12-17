import { Request, Response } from 'express';
import { GetCart } from '../../../contexts/orders/application/use-cases/get-cart';
import { AddToCart } from '../../../contexts/orders/application/use-cases/add-to-cart';
import { RemoveFromCart } from '../../../contexts/orders/application/use-cases/remove-from-cart';
import { Cart } from '../../../contexts/orders/domain/cart';

/** HTTP-контроллер корзины покупателя. */

function cartDto(cart: Cart) {
  return { userId: cart.userId, items: cart.toItems() };
}

export interface CartControllerDeps {
  getCart: GetCart;
  addToCart: AddToCart;
  removeFromCart: RemoveFromCart;
}

export function createCartController(deps: CartControllerDeps) {
  return {
    async get(req: Request, res: Response): Promise<void> {
      const cart = await deps.getCart.execute({ userId: req.user!.id });
      res.json({ cart: cartDto(cart) });
    },

    async add(req: Request, res: Response): Promise<void> {
      const { productId, quantity } = req.body ?? {};
      const cart = await deps.addToCart.execute({
        userId: req.user!.id,
        productId,
        quantity: Number(quantity),
      });
      res.status(201).json({ cart: cartDto(cart) });
    },

    async remove(req: Request, res: Response): Promise<void> {
      const cart = await deps.removeFromCart.execute({
        userId: req.user!.id,
        productId: req.params.productId,
      });
      res.json({ cart: cartDto(cart) });
    },
  };
}
