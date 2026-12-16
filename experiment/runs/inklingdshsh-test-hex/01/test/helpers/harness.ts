import type { PaymentGateway } from '../../src/contexts/payments/ports/paymentGateway.js';
import { RegisterUser } from '../../src/contexts/users/application/registerUser.js';
import { LoginUser } from '../../src/contexts/users/application/loginUser.js';
import { ListProducts } from '../../src/contexts/catalog/application/listProducts.js';
import { CreateProduct } from '../../src/contexts/catalog/application/createProduct.js';
import { UpdateProduct } from '../../src/contexts/catalog/application/updateProduct.js';
import { GetCart, AddCartItem, RemoveCartItem } from '../../src/contexts/orders/application/manageCart.js';
import { PlaceOrder } from '../../src/contexts/orders/application/placeOrder.js';
import { ListOrders, GetOrder } from '../../src/contexts/orders/application/listOrders.js';
import { CancelOrder } from '../../src/contexts/orders/application/cancelOrder.js';
import { PayOrder } from '../../src/contexts/payments/application/payOrder.js';
import { GetOrderPayments } from '../../src/contexts/payments/application/getOrderPayments.js';
import { OrdersServiceAdapter } from '../../src/infrastructure/persistence/ordersServiceAdapter.js';
import { ScryptPasswordHasher } from '../../src/infrastructure/auth/scryptPasswordHasher.js';
import { HmacTokenService } from '../../src/infrastructure/auth/hmacTokenService.js';
import {
  FakeUsersRepository,
  FakeProductsRepository,
  FakeCartsRepository,
  FakeOrdersRepository,
  FakePaymentsRepository,
  FakeTransactionManager,
  FakePayPalGateway,
} from './fakes.js';

/** In-memory gateway — deterministic success/failure switch. */
export class FakeGateway implements PaymentGateway {
  succeed = true;
  calls = 0;
  lastAmountKopecks: number | null = null;

  async charge(input: { amountKopecks: number }) {
    this.calls += 1;
    this.lastAmountKopecks = input.amountKopecks;
    if (!this.succeed) {
      return { success: false, failureReason: 'card declined' };
    }
    return { success: true, providerRef: `fake-${this.calls}` };
  }
}

export interface Harness {
  users: FakeUsersRepository;
  products: FakeProductsRepository;
  carts: FakeCartsRepository;
  orders: FakeOrdersRepository;
  payments: FakePaymentsRepository;
  gateway: FakeGateway;
  payPalGateway: FakePayPalGateway;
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
  payOrder: PayOrder;
  getOrderPayments: GetOrderPayments;
}

export function buildHarness(): Harness {
  const users = new FakeUsersRepository();
  const products = new FakeProductsRepository();
  const carts = new FakeCartsRepository();
  const orders = new FakeOrdersRepository();
  const payments = new FakePaymentsRepository();
  const gateway = new FakeGateway();
  const payPalGateway = new FakePayPalGateway();
  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService('test-secret');
  const transactionManager = new FakeTransactionManager([users, products, carts, orders, payments]);
  const ordersFacade = new OrdersServiceAdapter(orders);

  return {
    users,
    products,
    carts,
    orders,
    payments,
    gateway,
    payPalGateway,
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
    cancelOrder: new CancelOrder({ orders, stock: products, transactionManager }),
    payOrder: new PayOrder({ payments, cardGateway: gateway, payPalGateway, orders: ordersFacade, transactionManager }),
    getOrderPayments: new GetOrderPayments({ payments, orders: ordersFacade }),
  };
}

/** Convenience: register a buyer and a product. */
export async function seedUser(
  harness: Harness,
  email = 'buyer@example.com',
  password = 'password123',
  role: 'buyer' | 'admin' = 'buyer',
) {
  if (role === 'buyer') {
    return harness.registerUser.execute({ email, password });
  }
  // bypass the public API (which only creates buyers) for admin fixtures
  const existing = await harness.users.findByEmail(email);
  if (existing) return existing;
  const passwordHash = await harness.hasher.hash(password);
  const user = await harness.users.create({ email, passwordHash, role: 'admin' });
  return { id: user.id, email: user.email, role: user.role, createdAt: user.createdAt };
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
