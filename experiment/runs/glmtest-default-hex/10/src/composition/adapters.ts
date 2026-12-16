import { InventoryService } from '../contexts/catalog/application/inventory-service';
import { Product } from '../contexts/catalog/domain/product';
import { CartLine, CatalogGateway, OrderRefundPort, ProductView } from '../contexts/orders/domain/ports';
import { MarkOrderPaid } from '../contexts/orders/application/mark-order-paid';
import { ConflictError } from '../shared/errors';
import { OrderRepository } from '../contexts/orders/domain/ports';
import { RefundOrderPayment } from '../contexts/payments/application/refund-order-payment';
import {
  OrderPaymentPort,
  PayableOrder,
  RefundableOrder,
} from '../contexts/payments/domain/ports';

/**
 * Driving adapter: exposes the catalog context's application services under
 * the port declared by the orders context. This is the only bridge between
 * the two contexts; it lives in the composition root.
 */
export class CatalogGatewayAdapter implements CatalogGateway {
  constructor(private readonly inventory: InventoryService) {}

  async getProduct(productId: string): Promise<ProductView | null> {
    const product: Product | null = await this.inventory.getProduct(productId);
    if (!product) {
      return null;
    }
    return {
      id: product.id,
      title: product.title,
      priceMinorUnits: product.priceMinorUnits,
      currency: product.currency,
      stock: product.stock,
    };
  }

  async reserveStock(lines: readonly CartLine[]): Promise<boolean> {
    try {
      await this.inventory.reserve(lines);
      return true;
    } catch (error) {
      if (error instanceof ConflictError) {
        return false;
      }
      throw error;
    }
  }

  async releaseStock(lines: readonly CartLine[]): Promise<void> {
    await this.inventory.release(lines);
  }
}

/**
 * Driving adapter: exposes the orders context's capabilities under the port
 * declared by the payments context. Lives in the composition root.
 */
export class OrdersPaymentAdapter implements OrderPaymentPort {
  constructor(
    private readonly orders: OrderRepository,
    private readonly markOrderPaid: MarkOrderPaid,
    private readonly catalog: CatalogGateway,
  ) {}

  async getOrder(orderId: string): Promise<PayableOrder | null> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      return null;
    }
    return {
      orderId: order.id,
      userId: order.userId,
      status: order.status,
      totalMinorUnits: order.totalMinorUnits,
      currency: order.currency,
      deliveryRegion: order.deliveryRegion,
    };
  }

  async getRefundableOrder(orderId: string): Promise<RefundableOrder | null> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      return null;
    }
    return {
      orderId: order.id,
      userId: order.userId,
      status: order.status,
      currency: order.currency,
      deliveryRegion: order.deliveryRegion,
      subtotalMinorUnits: order.subtotalMinorUnits,
      discountMinorUnits: order.discountMinorUnits,
      items: order.items.map((item) => ({
        productId: item.productId,
        title: item.title,
        unitPriceMinorUnits: item.unitPriceMinorUnits,
        quantity: item.quantity,
      })),
    };
  }

  async releaseOrderItems(
    orderId: string,
    lines: ReadonlyArray<{ productId: string; quantity: number }>,
  ): Promise<void> {
    await this.catalog.releaseStock(lines);
  }

  async markPaid(orderId: string): Promise<void> {
    await this.markOrderPaid.execute(orderId);
  }
}

/**
 * Driving adapter: exposes the payments context's refund capability under the
 * port declared by the orders context. The orders context stays ignorant of
 * payment methods; the payments context picks the original provider.
 */
export class PaymentsRefundAdapter implements OrderRefundPort {
  constructor(private readonly refundService: RefundOrderPayment) {}

  refundOrderPayment(orderId: string, reason: string): Promise<boolean> {
    return this.refundService.execute(orderId, reason);
  }
}
