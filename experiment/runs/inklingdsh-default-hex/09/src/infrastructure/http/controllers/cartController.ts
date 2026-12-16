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
    // A single total is only meaningful when every line shares one currency.
    const currencies = new Set(lines.map((l) => l.currency));
    const singleCurrency = currencies.size === 1 ? lines[0]?.currency : null;
    const totalKopecks = singleCurrency
      ? lines.reduce((s, l) => s + l.lineTotalKopecks, 0)
      : null;
    res.json({ items: lines, ...(singleCurrency ? { currency: singleCurrency, totalKopecks } : {}) });
  });

  remove = handle(async (req: Request, res: Response) => {
    const user = req.user!;
    await this.removeFromCart.execute(user.id, req.params.productId!);
    res.json({ ok: true });
  });
}
