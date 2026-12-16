import { decimalValue, type Money } from "../../money.js";
import type { Notifications } from "../ports.js";

export class StubNotifications implements Notifications {
  async cancelled(
    buyerId: number,
    orderId: number,
    refund: Money | null,
    reason: string,
  ) {
    const message =
      "Заказ №" +
      orderId +
      " отменён. Причина — " +
      reason +
      (refund
        ? " Возвращено " + decimalValue(refund) + " " + refund.currency + "."
        : "");
    console.info({ buyerId, message });
  }
}
