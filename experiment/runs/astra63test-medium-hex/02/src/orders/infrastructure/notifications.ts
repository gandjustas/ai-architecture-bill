import type { Notifications } from "../ports.js";

export class StubNotifications implements Notifications {
  async cancelled(buyerId: number, orderId: number, refundedKopecks: number) {
    const message =
      "Заказ №" +
      orderId +
      " отменён." +
      (refundedKopecks ? " Возвращено " + refundedKopecks + " коп." : "");
    console.info({ buyerId, message });
  }
}
