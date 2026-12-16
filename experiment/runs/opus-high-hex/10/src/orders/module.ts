import type { Router } from 'express';
import type { CatalogApi } from '../catalog/api/CatalogApi';
import type { SqlExecutor } from '../platform/db/PgDatabase';
import type {
  Clock,
  EventPublisher,
  EventSubscriber,
  IdGenerator,
  TransactionManager,
} from '../shared/application/ports';
import type { OrdersApi } from './api/OrdersApi';
import { CancelOrder } from './application/CancelOrder';
import {
  AddCartItem,
  ChangeCartItemQuantity,
  ClearCart,
  GetCart,
  RemoveCartItem,
} from './application/cartUseCases';
import { MarkOrderDelivered } from './application/MarkOrderDelivered';
import { MarkOrderPaid } from './application/MarkOrderPaid';
import { GetOrder, ListOrders } from './application/orderQueries';
import { OrdersFacade } from './application/OrdersFacade';
import { PlaceOrder } from './application/PlaceOrder';
import { ReturnOrderItems } from './application/ReturnOrderItems';
import { StartOrderAssembly } from './application/StartOrderAssembly';
import { CatalogApiGateway } from './infrastructure/CatalogApiGateway';
import { subscribeToPaymentEvents } from './infrastructure/PaymentEventsSubscriber';
import { PgCartRepository } from './infrastructure/PgCartRepository';
import { PgOrderRepository } from './infrastructure/PgOrderRepository';
import { createCartRouter } from './interface/http/cartRoutes';
import { createOrderRouter } from './interface/http/orderRoutes';

export interface OrdersModule {
  readonly cartRouter: Router;
  readonly orderRouter: Router;
  readonly api: OrdersApi;
}

/** Сборка контекста orders: связывает порты с адаптерами и подписывается на события оплаты. */
export function createOrdersModule(deps: {
  db: SqlExecutor;
  tx: TransactionManager;
  ids: IdGenerator;
  clock: Clock;
  publisher: EventPublisher;
  subscriber: EventSubscriber;
  catalogApi: CatalogApi;
}): OrdersModule {
  const carts = new PgCartRepository(deps.db);
  const orders = new PgOrderRepository(deps.db);
  const catalog = new CatalogApiGateway(deps.catalogApi);

  subscribeToPaymentEvents(deps.subscriber, new MarkOrderPaid(orders, deps.publisher, deps.tx, deps.clock));

  return {
    cartRouter: createCartRouter({
      getCart: new GetCart(carts, catalog),
      addCartItem: new AddCartItem(carts, catalog, deps.tx),
      changeCartItemQuantity: new ChangeCartItemQuantity(carts, catalog, deps.tx),
      removeCartItem: new RemoveCartItem(carts, catalog, deps.tx),
      clearCart: new ClearCart(carts, catalog, deps.tx),
    }),
    orderRouter: createOrderRouter({
      placeOrder: new PlaceOrder(carts, orders, catalog, deps.publisher, deps.tx, deps.ids, deps.clock),
      listOrders: new ListOrders(orders),
      getOrder: new GetOrder(orders),
      cancelOrder: new CancelOrder(orders, catalog, deps.publisher, deps.tx, deps.clock),
      startOrderAssembly: new StartOrderAssembly(orders, deps.publisher, deps.tx, deps.clock),
      markOrderDelivered: new MarkOrderDelivered(orders, deps.publisher, deps.tx, deps.clock),
      returnOrderItems: new ReturnOrderItems(orders, catalog, deps.publisher, deps.tx, deps.ids, deps.clock),
    }),
    api: new OrdersFacade(orders),
  };
}
