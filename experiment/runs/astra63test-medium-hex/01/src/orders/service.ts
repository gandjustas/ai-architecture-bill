import { integer } from "../shared.js";
import type { Payments, PaymentInput } from "../payments/ports.js";
import type { UnitOfWork } from "./ports.js";
import { place, transition, type Line } from "./domain.js";
export class Orders {
  constructor(
    private work: UnitOfWork,
    private payments: Payments,
  ) {}
  cart(buyer: number) {
    return this.work.run((repo) => repo.cart(buyer));
  }
  setItem(buyer: number, productId: number, quantity: unknown) {
    integer(productId);
    integer(quantity, 0);
    return this.work.run(async (repo, inventory) => {
      await repo.lockCart(buyer);
      await inventory.lookup(productId);
      await repo.setItem(buyer, { productId, quantity });
      return repo.cart(buyer);
    });
  }
  checkout(buyer: number) {
    return this.work.run(async (repo, inventory) => {
      await repo.lockCart(buyer);
      const items: Line[] = [];
      // Acquire stock locks in product order, including during cancellation.
      const cart = await repo.cart(buyer);
      for (const item of cart.sort((a, b) => a.productId - b.productId)) {
        const { name, priceKopecks } = await inventory.reserve(
          item.productId,
          item.quantity,
        );
        items.push({ ...item, name, priceKopecks });
      }
      const order = await repo.insert(place(buyer, items));
      await repo.clear(buyer);
      return order;
    });
  }
  pay(buyer: number, id: number, input: PaymentInput) {
    integer(id);
    return this.work.run(async (repo) => {
      const order = transition(await repo.lockOrder(id), buyer, "paid");
      await this.payments.pay(id, order.totalKopecks, input);
      await repo.saveStatus(order);
      return order;
    });
  }
  cancel(buyer: number, id: number) {
    integer(id);
    return this.work.run(async (repo, inventory) => {
      const order = transition(await repo.lockOrder(id), buyer, "cancelled");
      for (const item of order.items)
        await inventory.release(item.productId, item.quantity);
      await repo.saveStatus(order);
      return order;
    });
  }
  list(buyer?: number) {
    return this.work.run((repo) => repo.list(buyer));
  }
}
