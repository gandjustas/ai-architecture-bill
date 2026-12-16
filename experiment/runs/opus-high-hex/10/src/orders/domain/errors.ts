import { ConflictError, NotFoundError, ValidationError } from '../../shared/domain/errors';

export class EmptyCartError extends ValidationError {
  constructor() {
    super('Cart is empty', 'CART_EMPTY');
  }
}

export class EmptyOrderError extends ValidationError {
  constructor() {
    super('Order must contain at least one item', 'ORDER_EMPTY');
  }
}

/** В одном заказе (и в одной корзине, из которой он оформляется) все товары должны быть в одной валюте. */
export class MixedCurrencyOrderError extends ValidationError {
  constructor(currencies: readonly string[]) {
    super(
      `Items priced in different currencies (${[...new Set(currencies)].sort().join(', ')}) cannot be combined in one order`,
      'MIXED_CURRENCIES',
    );
  }
}

export class UnknownPromoCodeError extends ValidationError {
  constructor(code: string) {
    super(`Promo code "${code}" is not valid`, 'INVALID_PROMO_CODE');
  }
}

export class OrderNotFoundError extends NotFoundError {
  constructor(orderId: string) {
    super(`Order ${orderId} not found`, 'ORDER_NOT_FOUND');
  }
}

export class UnknownProductError extends NotFoundError {
  constructor(productId: string) {
    super(`Product ${productId} not found`, 'PRODUCT_NOT_FOUND');
  }
}

export class QuantityExceedsStockError extends ConflictError {
  constructor(productId: string, available: number) {
    super(`Only ${available} item(s) of product ${productId} are in stock`, 'INSUFFICIENT_STOCK');
  }
}

export class OrderNotCancellableError extends ConflictError {
  constructor(orderId: string, status: string) {
    super(`Order ${orderId} cannot be cancelled in status "${status}"`, 'ORDER_NOT_CANCELLABLE');
  }
}

export class OrderAlreadyDeliveredError extends ConflictError {
  constructor(orderId: string) {
    super(`Order ${orderId} has already been delivered and cannot be cancelled`, 'ORDER_ALREADY_DELIVERED');
  }
}

/** После начала сборки заказ отменить нельзя — ни оплаченный, ни неоплаченный. */
export class OrderAssemblyStartedError extends ConflictError {
  constructor(orderId: string) {
    super(`Assembly of order ${orderId} has already started, so it cannot be cancelled`, 'ORDER_ASSEMBLY_STARTED');
  }
}

export class OrderNotAssemblableError extends ConflictError {
  constructor(orderId: string, reason: string) {
    super(`Assembly of order ${orderId} cannot be started: ${reason}`, 'ORDER_NOT_ASSEMBLABLE');
  }
}

export class OrderNotDeliverableError extends ConflictError {
  constructor(orderId: string, status: string) {
    super(`Order ${orderId} cannot be marked as delivered in status "${status}"`, 'ORDER_NOT_DELIVERABLE');
  }
}

export class OrderAlreadyPaidError extends ConflictError {
  constructor(orderId: string) {
    super(`Order ${orderId} is already paid`, 'ORDER_ALREADY_PAID');
  }
}

export class OrderNotPayableError extends ConflictError {
  constructor(orderId: string, status: string) {
    super(`Order ${orderId} cannot be paid in status "${status}"`, 'ORDER_NOT_PAYABLE');
  }
}

export class OrderBelowMinimumPaymentError extends ConflictError {
  constructor(orderId: string, minimumMinor: number, currency: string) {
    super(
      `Order ${orderId} cannot be paid: its total is below the minimum of ${minimumMinor} ${currency} (minor units)`,
      'ORDER_BELOW_MINIMUM_PAYMENT',
    );
  }
}

export class PaymentAmountMismatchError extends ConflictError {
  constructor(orderId: string) {
    super(`Payment currency does not match the currency of order ${orderId}`, 'PAYMENT_AMOUNT_MISMATCH');
  }
}

/** Вернуть позиции (с возвратом денег) можно только у полностью оплаченного заказа: оплачен или доставлен. */
export class OrderNotReturnableError extends ConflictError {
  constructor(orderId: string, status: string) {
    super(`Items of order ${orderId} cannot be returned in status "${status}"`, 'ORDER_NOT_RETURNABLE');
  }
}

export class ItemNotInOrderError extends ValidationError {
  constructor(orderId: string, productId: string) {
    super(`Product ${productId} is not part of order ${orderId}`, 'ITEM_NOT_IN_ORDER');
  }
}

/** Вернуть можно не больше, чем куплено, за вычетом уже возвращённого. */
export class ReturnQuantityExceededError extends ConflictError {
  constructor(orderId: string, productId: string, requested: number, returnable: number) {
    super(
      `Cannot return ${requested} item(s) of product ${productId} in order ${orderId}: only ${returnable} can be returned`,
      'RETURN_QUANTITY_EXCEEDED',
    );
  }
}

/** Сумма всех возвратов по заказу не может превысить оплаченное. */
export class RefundExceedsPaidError extends ConflictError {
  constructor(orderId: string, refundMinor: number, availableMinor: number, currency: string) {
    super(
      `Refund of ${refundMinor} ${currency} exceeds the ${availableMinor} ${currency} still refundable for order ${orderId} (minor units)`,
      'REFUND_EXCEEDS_PAID',
    );
  }
}

/** Переплата запрещена: платёж не может быть больше неоплаченного остатка заказа. */
export class OrderOverpaymentError extends ConflictError {
  constructor(orderId: string, amountMinor: number, outstandingMinor: number, currency: string) {
    super(
      `Payment of ${amountMinor} ${currency} exceeds the outstanding amount ${outstandingMinor} ${currency} of order ${orderId} (minor units)`,
      'PAYMENT_EXCEEDS_OUTSTANDING',
    );
  }
}
