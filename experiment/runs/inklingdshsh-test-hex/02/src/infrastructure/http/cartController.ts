import type { Request, Response } from 'express';
import type {
  AddCartItem,
  GetCart,
  RemoveCartItem,
} from '../../contexts/orders/application/manageCart.js';

export interface CartControllerDeps {
  getCart: GetCart;
  addCartItem: AddCartItem;
  removeCartItem: RemoveCartItem;
}

export function createCartController(deps: CartControllerDeps) {
  return {
    async get(req: Request, res: Response): Promise<void> {
      const items = await deps.getCart.execute(req.user!.id);
      res.json({ items });
    },

    async add(req: Request, res: Response): Promise<void> {
      const items = await deps.addCartItem.execute(
        req.user!.id,
        req.body?.productId,
        req.body?.quantity,
      );
      res.status(201).json({ items });
    },

    async remove(req: Request, res: Response): Promise<void> {
      const items = await deps.removeCartItem.execute(req.user!.id, String(req.params.productId));
      res.json({ items });
    },
  };
}
