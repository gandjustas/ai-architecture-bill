import { Authenticate } from '../contexts/users/application/authenticate';
import { LoginUser } from '../contexts/users/application/login-user';
import { RegisterUser } from '../contexts/users/application/register-user';
import { AccessPolicy } from '../contexts/users/domain/access-policy';
import { CreateProduct } from '../contexts/catalog/application/create-product';
import { GetProduct } from '../contexts/catalog/application/get-product';
import { ListProducts } from '../contexts/catalog/application/list-products';
import { UpdateProduct } from '../contexts/catalog/application/update-product';
import { AddItemToCart } from '../contexts/orders/application/add-item-to-cart';
import { CancelOrder } from '../contexts/orders/application/cancel-order';
import { CheckoutCart } from '../contexts/orders/application/checkout-cart';
import { GetCart } from '../contexts/orders/application/get-cart';
import { GetOrder } from '../contexts/orders/application/get-order';
import { ListOrders } from '../contexts/orders/application/list-orders';
import { MarkOrderDelivered } from '../contexts/orders/application/mark-order-delivered';
import { StartOrderAssembly } from '../contexts/orders/application/start-order-assembly';
import { RemoveFromCart } from '../contexts/orders/application/remove-from-cart';
import { GetOrderPayment } from '../contexts/payments/application/get-order-payment';
import { GetOrderRefund } from '../contexts/payments/application/get-order-refund';
import { PayOrder } from '../contexts/payments/application/pay-order';
import { RefundOrderItems } from '../contexts/payments/application/refund-order-items';

/** Use cases the HTTP layer is allowed to call. Nothing else crosses over. */
export interface HttpDeps {
  accessPolicy: AccessPolicy;
  authenticate: Authenticate;
  registerUser: RegisterUser;
  loginUser: LoginUser;
  createProduct: CreateProduct;
  getProduct: GetProduct;
  listProducts: ListProducts;
  updateProduct: UpdateProduct;
  addToCart: AddItemToCart;
  getCart: GetCart;
  removeFromCart: RemoveFromCart;
  checkout: CheckoutCart;
  listOrders: ListOrders;
  getOrder: GetOrder;
  cancelOrder: CancelOrder;
  markOrderDelivered: MarkOrderDelivered;
  startOrderAssembly: StartOrderAssembly;
  payOrder: PayOrder;
  getOrderPayment: GetOrderPayment;
  getOrderRefund: GetOrderRefund;
  refundOrderItems: RefundOrderItems;
}
