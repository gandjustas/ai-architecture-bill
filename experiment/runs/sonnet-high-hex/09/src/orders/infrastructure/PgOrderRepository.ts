import { PgDatabase } from '../../shared/infrastructure/pg/PgDatabase';
import { Currency } from '../../shared/kernel/money';
import { Region } from '../../shared/kernel/region';
import { OrderRepository } from '../application/ports';
import { DiscountRule } from '../domain/pricing';
import { Order, OrderItem, OrderStatus } from '../domain/Order';

interface OrderRow {
  id: string;
  customer_id: string;
  delivery_region: string; // регион заказа - по нему сотрудники получают доступ к заказу
  delivery_city: string;
  delivery_street: string;
  delivery_building: string;
  delivery_apartment: string | null;
  delivery_postal_code: string | null;
  status: OrderStatus;
  total_kopecks: string; // итог после скидки
  discount_kopecks: string;
  discount_percent: number;
  promo_code: string | null;
  discount_rule: DiscountRule | null;
  paid_kopecks: string; // сумма успешных платежей
  pending_kopecks: string; // сумма платежей «в пути»
  currency: Currency;
  created_at: Date;
  paid_at: Date | null;
  assembly_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  cancellation_reason: string | null;
}

interface ItemRow {
  order_id: string;
  product_id: string;
  product_name: string;
  unit_price_kopecks: string; // BIGINT приходит строкой
  quantity: number;
}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly db: PgDatabase) {}

  async save(order: Order): Promise<void> {
    await this.db.run(async () => {
      await this.db.query(
        // Скидка, промокод и адрес доставки (с регионом) фиксируются при создании и не обновляются (в ON CONFLICT их нет)
        `INSERT INTO orders (id, customer_id, delivery_region, delivery_city, delivery_street, delivery_building,
                             delivery_apartment, delivery_postal_code, status, total_kopecks, discount_kopecks,
                             discount_percent, promo_code, discount_rule, paid_kopecks, pending_kopecks, currency,
                             created_at, paid_at, assembly_started_at, delivered_at, cancelled_at, cancellation_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
         ON CONFLICT (id) DO UPDATE
           SET status = EXCLUDED.status, paid_kopecks = EXCLUDED.paid_kopecks,
               pending_kopecks = EXCLUDED.pending_kopecks, paid_at = EXCLUDED.paid_at,
               assembly_started_at = EXCLUDED.assembly_started_at, delivered_at = EXCLUDED.delivered_at,
               cancelled_at = EXCLUDED.cancelled_at, cancellation_reason = EXCLUDED.cancellation_reason`,
        [
          order.id,
          order.customerId,
          order.deliveryAddress.region,
          order.deliveryAddress.city,
          order.deliveryAddress.street,
          order.deliveryAddress.building,
          order.deliveryAddress.apartment,
          order.deliveryAddress.postalCode,
          order.status,
          order.totalKopecks,
          order.discountKopecks,
          order.discountPercent,
          order.promoCode,
          order.discountRule,
          order.paidKopecks,
          order.pendingKopecks,
          order.currency,
          order.createdAt,
          order.paidAt,
          order.assemblyStartedAt,
          order.deliveredAt,
          order.cancelledAt,
          order.cancellationReason,
        ],
      );
      // Состав заказа неизменяем: позиции пишутся один раз
      for (const item of order.items) {
        await this.db.query(
          `INSERT INTO order_items (order_id, product_id, product_name, unit_price_kopecks, quantity)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (order_id, product_id) DO NOTHING`,
          [order.id, item.productId, item.productName, item.unitPriceKopecks, item.quantity],
        );
      }
    });
  }

  async findById(id: string, options: { forUpdate?: boolean } = {}): Promise<Order | null> {
    const lock = options.forUpdate ? ' FOR UPDATE' : '';
    const { rows } = await this.db.query<OrderRow>(`SELECT * FROM orders WHERE id = $1${lock}`, [id]);
    if (!rows[0]) return null;
    return (await this.hydrate(rows))[0] ?? null;
  }

  async findByCustomerId(customerId: string): Promise<Order[]> {
    const { rows } = await this.db.query<OrderRow>(
      'SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC, id',
      [customerId],
    );
    return this.hydrate(rows);
  }

  async findByRegion(region: Region): Promise<Order[]> {
    const { rows } = await this.db.query<OrderRow>(
      'SELECT * FROM orders WHERE delivery_region = $1 ORDER BY created_at DESC, id',
      [region],
    );
    return this.hydrate(rows);
  }

  private async hydrate(orderRows: OrderRow[]): Promise<Order[]> {
    if (orderRows.length === 0) return [];
    const { rows: itemRows } = await this.db.query<ItemRow>(
      'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY product_name, product_id',
      [orderRows.map((r) => r.id)],
    );

    const itemsByOrder = new Map<string, OrderItem[]>();
    for (const row of itemRows) {
      const list = itemsByOrder.get(row.order_id) ?? [];
      list.push({
        productId: row.product_id,
        productName: row.product_name,
        unitPriceKopecks: Number(row.unit_price_kopecks),
        quantity: row.quantity,
      });
      itemsByOrder.set(row.order_id, list);
    }

    return orderRows.map((row) =>
      Order.restore({
        id: row.id,
        customerId: row.customer_id,
        deliveryAddress: {
          region: row.delivery_region,
          city: row.delivery_city,
          street: row.delivery_street,
          building: row.delivery_building,
          apartment: row.delivery_apartment,
          postalCode: row.delivery_postal_code,
        },
        currency: row.currency,
        items: itemsByOrder.get(row.id) ?? [],
        discountKopecks: Number(row.discount_kopecks),
        discountPercent: row.discount_percent,
        promoCode: row.promo_code,
        discountRule: row.discount_rule,
        paidKopecks: Number(row.paid_kopecks),
        pendingKopecks: Number(row.pending_kopecks),
        status: row.status,
        createdAt: row.created_at,
        paidAt: row.paid_at,
        assemblyStartedAt: row.assembly_started_at,
        deliveredAt: row.delivered_at,
        cancelledAt: row.cancelled_at,
        cancellationReason: row.cancellation_reason,
      }),
    );
  }
}
