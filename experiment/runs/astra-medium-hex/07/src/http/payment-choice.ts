import { PaymentChoice } from '../payments/contracts';
import { Failure } from '../shared/errors';

export function paymentChoice(body: unknown): PaymentChoice {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new Failure('invalid', 'Требуется объект с параметрами оплаты');
  const { method = 'card', cardToken, approvalId } = body as Record<string, unknown>;
  if (method === 'card' && approvalId === undefined && validAuthorization(cardToken))
    return { method, cardToken };
  if (method === 'paypal' && cardToken === undefined && validAuthorization(approvalId))
    return { method, approvalId };
  throw new Failure('invalid', 'Укажите card и cardToken или paypal и approvalId');
}

function validAuthorization(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 128;
}
