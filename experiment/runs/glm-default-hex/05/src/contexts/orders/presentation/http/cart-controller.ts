import { Request, Response } from 'express';
import { currentActor } from '../../../../shared/presentation/http/auth';
import { requireInt, requireUuid, requireUuidParam } from '../../../../shared/presentation/http/validate';
import { MAX_QUANTITY_PER_PRODUCT } from '../../domain/cart';
import { AddToCart, RemoveCartItem, UpdateCartItem, ViewCart } from '../../application/use-cases/cart';

export class CartController {
  constructor(
    private readonly viewCart: ViewCart,
    private readonly addToCart: AddToCart,
    private readonly updateCartItem: UpdateCartItem,
    private readonly removeCartItem: RemoveCartItem,
  ) {}

  get = async (req: Request, res: Response): Promise<void> => {
    res.status(200).json(await this.viewCart.execute(currentActor(req)));
  };

  addItem = async (req: Request, res: Response): Promise<void> => {
    const actor = currentActor(req);
    const body = req.body as Record<string, unknown>;
    await this.addToCart.execute(actor, {
      productId: requireUuid(body, 'productId'),
      quantity: requireInt(body, 'quantity', { min: 1, max: MAX_QUANTITY_PER_PRODUCT }),
    });
    res.status(200).json(await this.viewCart.execute(actor));
  };

  updateItem = async (req: Request, res: Response): Promise<void> => {
    const actor = currentActor(req);
    const body = req.body as Record<string, unknown>;
    await this.updateCartItem.execute(actor, {
      productId: requireUuidParam(req, 'productId'),
      quantity: requireInt(body, 'quantity', { min: 1, max: MAX_QUANTITY_PER_PRODUCT }),
    });
    res.status(200).json(await this.viewCart.execute(actor));
  };

  removeItem = async (req: Request, res: Response): Promise<void> => {
    const actor = currentActor(req);
    await this.removeCartItem.execute(actor, requireUuidParam(req, 'productId'));
    res.status(200).json(await this.viewCart.execute(actor));
  };
}
