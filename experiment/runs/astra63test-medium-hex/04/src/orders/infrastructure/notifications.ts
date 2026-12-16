import { decimalValue, type Money } from "../../money.js";
import type { Notifications } from "../ports.js";

export class StubNotifications implements Notifications {
  async cancelled(buyerId: number, orderId: number, refund: Money | null) {
    const message =
      "Заказ №" +
      orderId +
      " отменён." +
      (refund
        ? " Возвращено " + decimalValue(refund) + " " + refund.currency + "."
        : "");
    console.info({ buyerId, message });
  }
}
