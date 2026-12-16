import { check, integer } from "../shared.js";
import type { User } from "../users/ports.js";
import type { Payments, PaymentInput } from "../payments/ports.js";
import type { UnitOfWork, Notifications } from "./ports.js";
import {
  place,
  markPaid,
  cancelOrder,
  startAssembly,
  deliver,
  total,
  type Line,
} from "./domain.js";
export class Orders {
  constructor(
    private work: UnitOfWork,
    private payments: Payments,
    private notifications: Notifications,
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
  checkout(buyer: number, promoCode?: unknown) {
    return this.work.run(async (repo, inventory) => {
      await repo.lockCart(buyer);
      const items: Line[] = [];
      // Acquire stock locks in product order, including during cancellation.
      const cart = await repo.cart(buyer);
      for (const item of cart.sort((a, b) => a.productId - b.productId)) {
        const { name, priceKopecks, currency } = await inventory.reserve(
          item.productId,
          item.quantity,
        );
        items.push({ ...item, name, priceKopecks, currency });
      }
      const order = await repo.insert(place(buyer, items, promoCode));
      await repo.clear(buyer);
      return order;
    });
  }
  pay(buyer: number, id: number, input: PaymentInput) {
    integer(id);
    return this.work.run(async (repo) => {
      const order = markPaid(await repo.lockOrder(id), buyer);
      order.paymentMethod = await this.payments.pay(id, total(order), input);
      await repo.saveStatus(order);
      return order;
    });
  }
  startAssembly(id: number) {
    integer(id);
    return this.work.run(async (repo) => {
      const order = startAssembly(await repo.lockOrder(id));
      await repo.saveStatus(order);
      return order;
    });
  }
  deliver(id: number) {
    integer(id);
    return this.work.run(async (repo) => {
      const order = deliver(await repo.lockOrder(id));
      await repo.saveStatus(order);
      return order;
    });
  }
  async cancel(user: User, id: number, reason: unknown) {
    const role = user.role;
    check(role === "buyer" || role === "admin", "forbidden");
    integer(id);
    const cancelled = await this.work.run(async (repo, inventory) => {
      const order = cancelOrder(
        await repo.lockOrder(id),
        { role, id: user.id },
        reason,
      );
      for (const item of order.items)
        await inventory.release(item.productId, item.quantity);
      if (order.paymentMethod)
        order.refund = await this.payments.refund(
          id,
          total(order),
          order.paymentMethod,
          order.cancellationReason,
        );
      await repo.saveStatus(order);
      return order;
    });
    await this.notifications.cancelled(
      cancelled.buyerId,
      id,
      cancelled.refund,
      cancelled.cancellationReason,
    );
    return cancelled;
  }
  list(user: User) {
    check(
      user.role === "buyer" || user.role === "manager" || user.role === "admin",
      "forbidden",
    );
    return this.work.run((repo) =>
      repo.list(user.role === "buyer" ? user.id : undefined),
    );
  }
  listPayments(user: User) {
    check(user.role === "support" || user.role === "admin", "forbidden");
    return this.work.run((repo) => repo.listPayments());
  }
}
