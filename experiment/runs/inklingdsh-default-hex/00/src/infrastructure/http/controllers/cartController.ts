import { Request, Response } from 'express';
import { AddToCartUseCase, GetCartUseCase, RemoveFromCartUseCase } from '../../../application/orders/cart';
import { handle } from '../handle';

export class CartController {
  constructor(
    private readonly addToCart: AddToCartUseCase,
    private readonly getCart: GetCartUseCase,
    private readonly removeFromCart: RemoveFromCartUseCase,
  ) {}

  add = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const body = req.body ?? {};
    await this.addToCart.execute({ userId: user.id, productId: body.productId, quantity: body.quantity });
    res.status(201).json({ ok: true });
  });

  get = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    const lines = await this.getCart.execute(user.id);
    res.json({ items: lines, totalKopecks: lines.reduce((s, l) => s + l.lineTotalKopecks, 0) });
  });

  remove = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    await this.removeFromCart.execute(user.id, req.params.productId!);
    res.json({ ok: true });
  });
}
