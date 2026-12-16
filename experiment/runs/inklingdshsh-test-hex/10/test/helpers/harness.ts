import type { PaymentGateway } from '../../src/contexts/payments/ports/paymentGateway.js';
import type { Currency } from '../../src/shared/currency.js';
import { RegisterUser } from '../../src/contexts/users/application/registerUser.js';
import { LoginUser } from '../../src/contexts/users/application/loginUser.js';
import { ListProducts } from '../../src/contexts/catalog/application/listProducts.js';
import { CreateProduct } from '../../src/contexts/catalog/application/createProduct.js';
import { UpdateProduct } from '../../src/contexts/catalog/application/updateProduct.js';
import { GetCart, AddCartItem, RemoveCartItem } from '../../src/contexts/orders/application/manageCart.js';
import { PlaceOrder } from '../../src/contexts/orders/application/placeOrder.js';
import { ListOrders, GetOrder } from '../../src/contexts/orders/application/listOrders.js';
import { CancelOrder } from '../../src/contexts/orders/application/cancelOrder.js';
import { RefundOrderItems } from '../../src/contexts/orders/application/refundOrderItems.js';
import { DeliverOrder } from '../../src/contexts/orders/application/deliverOrder.js';
import { StartAssembly } from '../../src/contexts/orders/application/startAssembly.js';
import { PayOrder } from '../../src/contexts/payments/application/payOrder.js';
import { GetOrderPayments } from '../../src/contexts/payments/application/getOrderPayments.js';
import { RefundOrder } from '../../src/contexts/payments/application/refundOrder.js';
import { OrdersServiceAdapter } from '../../src/infrastructure/persistence/ordersServiceAdapter.js';
import { ScryptPasswordHasher } from '../../src/infrastructure/auth/scryptPasswordHasher.js';
import { HmacTokenService } from '../../src/infrastructure/auth/hmacTokenService.js';
import {
  FakeUsersRepository,
  FakeProductsRepository,
  FakeCartsRepository,
  FakeOrdersRepository,
  FakePaymentsRepository,
  FakeRefundsRepository,
  FakeTransactionManager,
  FakePayPalGateway,
  FakeNotificationService,
} from './fakes.js';

/** In-memory gateway — deterministic success/failure switch. */
export class FakeGateway implements PaymentGateway {
  succeed = true;
  failRefund = false;
  calls = 0;
  lastAmountKopecks: number | null = null;
  refundCalls = 0;

  async charge(input: { amountKopecks: number; currency: Currency }) {
    this.calls += 1;
    this.lastAmountKopecks = input.amountKopecks;
    if (!this.succeed) {
      return { success: false, failureReason: 'card declined' };
    }
    return { success: true, providerRef: `fake-${this.calls}` };
  }

  async refund(input: { amountKopecks: number; currency: Currency; chargeRef?: string }) {
    this.refundCalls += 1;
    if (this.failRefund) {
      return { success: false, failureReason: 'card refund declined' };
    }
    return { success: true, providerRef: `fake-refund-${this.refundCalls}` };
  }
}

export interface Harness {
  users: FakeUsersRepository;
  products: FakeProductsRepository;
  carts: FakeCartsRepository;
  orders: FakeOrdersRepository;
  payments: FakePaymentsRepository;
  refunds: FakeRefundsRepository;
  gateway: FakeGateway;
  payPalGateway: FakePayPalGateway;
  notifications: FakeNotificationService;
  hasher: ScryptPasswordHasher;
  tokens: HmacTokenService;
  // use cases
  registerUser: RegisterUser;
  loginUser: LoginUser;
  listProducts: ListProducts;
  createProduct: CreateProduct;
  updateProduct: UpdateProduct;
  getCart: GetCart;
  addCartItem: AddCartItem;
  removeCartItem: RemoveCartItem;
  placeOrder: PlaceOrder;
  listOrders: ListOrders;
  getOrder: GetOrder;
  cancelOrder: CancelOrder;
  refundOrderItems: RefundOrderItems;
  deliverOrder: DeliverOrder;
  startAssembly: StartAssembly;
  payOrder: PayOrder;
  getOrderPayments: GetOrderPayments;
  refundOrder: RefundOrder;
}

export function buildHarness(): Harness {
  const users = new FakeUsersRepository();
  const products = new FakeProductsRepository();
  const carts = new FakeCartsRepository();
  const orders = new FakeOrdersRepository();
  const payments = new FakePaymentsRepository();
  const refunds = new FakeRefundsRepository();
  const gateway = new FakeGateway();
  const payPalGateway = new FakePayPalGateway();
  const notifications = new FakeNotificationService();
  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService('test-secret');
  const transactionManager = new FakeTransactionManager([users, products, carts, orders, payments, refunds]);
  const ordersFacade = new OrdersServiceAdapter(orders);

  const refundOrder = new RefundOrder({ payments, refunds, cardGateway: gateway, payPalGateway });

  return {
    users,
    products,
    carts,
    orders,
    payments,
    refunds,
    gateway,
    payPalGateway,
    notifications,
    hasher,
    tokens,
    registerUser: new RegisterUser({ users, passwordHasher: hasher }),
    loginUser: new LoginUser({ users, passwordHasher: hasher, tokens }),
    listProducts: new ListProducts({ products }),
    createProduct: new CreateProduct({ products }),
    updateProduct: new UpdateProduct({ products }),
    getCart: new GetCart({ carts, stock: products }),
    addCartItem: new AddCartItem({ carts, stock: products }),
    removeCartItem: new RemoveCartItem({ carts, stock: products }),
    placeOrder: new PlaceOrder({ carts, orders, stock: products, products, transactionManager }),
    listOrders: new ListOrders({ orders }),
    getOrder: new GetOrder({ orders }),
    cancelOrder: new CancelOrder({ orders, stock: products, refunds: refundOrder, notifications, transactionManager }),
    refundOrderItems: new RefundOrderItems({ orders, stock: products, refunds: refundOrder, transactionManager }),
    deliverOrder: new DeliverOrder({ orders }),
    startAssembly: new StartAssembly({ orders }),
    payOrder: new PayOrder({ payments, cardGateway: gateway, payPalGateway, orders: ordersFacade, transactionManager }),
    getOrderPayments: new GetOrderPayments({ payments, orders: ordersFacade }),
    refundOrder,
  };
}

/** Convenience: register a buyer and a product. For staff roles, bypass the
 *  public API (which only creates buyers). */
export async function seedUser(
  harness: Harness,
  email = 'buyer@example.com',
  password = 'password123',
  role: 'buyer' | 'manager' | 'support' | 'admin' = 'buyer',
  region: string | null = null,
) {
  if (role === 'buyer') {
    return harness.registerUser.execute({ email, password, region });
  }
  // bypass the public API (which only creates buyers) for staff fixtures
  const existing = await harness.users.findByEmail(email);
  if (existing) return existing;
  const passwordHash = await harness.hasher.hash(password);
  const user = await harness.users.create({ email, passwordHash, role, region });
  return user;
}

export async function seedProduct(
  harness: Harness,
  input: { name?: string; priceKopecks?: number; stock?: number } = {},
) {
  return harness.createProduct.execute({
    name: input.name ?? 'Test product',
    priceKopecks: input.priceKopecks ?? 10000,
    stock: input.stock ?? 10,
  });
}
