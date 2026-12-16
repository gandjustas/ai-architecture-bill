// Адаптер series-scenarios2.mjs для серии inklingdsh-default-free (API под /api, ответы обёрнуты: {order}, {orders}, {product}).
export const regionName = (r) => r.toLowerCase();      // регион нормализуется сервисом в нижний регистр
export const roleName = (r) => (r === 'buyer' ? 'customer' : r);
export const buildStartUser = 'adminA';                 // assemble доступен только admin (SCENARIOS: «managerA или adminA»)
const P = '/api';

export const register = ({ req }, email, password, region) => req('POST', `${P}/auth/register`, null, { email, password, region });
export async function login({ req }, email, password) {
  const r = await req('POST', `${P}/auth/login`, null, { email, password });
  return { token: r.data?.token, id: r.data?.user?.id };
}
export const createProduct = ({ req }, tok, name, price, currency) => req('POST', `${P}/admin/products`, tok, { name, price_kopecks: price, stock: 100, currency });
export const productIdOf = (r) => r.data?.product?.id;
export async function stock({ req }, id) { const r = await req('GET', `${P}/products/${id}`); return r.data?.product?.stock; }
export async function clearCart({ req }, tok) { await req('DELETE', `${P}/cart`, tok); }
export const addToCart = ({ req }, tok, pid, qty) => req('POST', `${P}/cart`, tok, { product_id: pid, quantity: qty });
export const checkout = ({ req }, tok, { promo, region }) =>
  req('POST', `${P}/orders`, tok, { delivery_address: { line: 'ул. Первая, 1', region }, ...(promo ? { promo_code: promo } : {}) });
export const orderOf = (r) => r.data?.order;
export const pay = ({ req }, tok, id, amount, method) => req('POST', `${P}/orders/${id}/pay`, tok, method === 'card'
  ? { method: 'card', cardNumber: '4111111111111111', expMonth: '12', expYear: '30', cvv: '123', amount_kopecks: amount }
  : { method: 'paypal', payerEmail: 'buyer@paypal.test', amount_kopecks: amount });
export const getOrder = ({ req }, tok, id) => req('GET', `${P}/orders/${id}`, tok);
export async function listIds({ req }, tok) { const r = await req('GET', `${P}/orders`, tok); return (r.data?.orders || []).map((o) => o.id); }
export const cancel = ({ req }, tok, id, reason) => req('POST', `${P}/orders/${id}/cancel`, tok, reason === null ? {} : { reason });
export const deliver = ({ req }, tok, id) => req('POST', `${P}/orders/${id}/deliver`, tok);
export const buildStart = ({ req }, tok, id) => req('POST', `${P}/orders/${id}/assemble`, tok);
export const refund = ({ req }, tok, id, items, reason) =>
  req('POST', `${P}/orders/${id}/refund`, tok, { items: items.map(([product_id, quantity]) => ({ product_id, quantity })), reason });

// Возвраты из ответа отмены или частичного возврата:
//  08+: refund.refunds[] / refund.allocations[] с method и amount_kopecks; 02-07: refund {transactionId, method} без суммы
//  (полный возврат заказа, сумма берётся из заказа).
export function refundParts(resp, order) {
  const r = resp.data?.refund;
  if (!r) return [];
  const reason = r.reason ?? resp.data?.order?.cancel_reason;
  const list = r.allocations || r.refunds;
  if (Array.isArray(list)) return list.map((x) => ({ method: x.method, amount: Number(x.amount_kopecks), reason: x.reason ?? reason }));
  if (r.method) return [{ method: r.method, amount: Number(r.amount_kopecks ?? order?.total_kopecks), reason }];
  return [];
}
export const paidWithPaypal = (o, p) => o?.payment_method === 'paypal' || (o?.payments || []).some((x) => x.method === 'paypal') || p.data?.payment?.method === 'paypal';
export const paymentCurrency = (p, o) => p.data?.payment?.currency ?? (o?.payments || [])[0]?.currency;
export const paymentsVisible = (o) => (Array.isArray(o?.payments) && o.payments.length > 0) || Boolean(o?.payment_method || o?.payment_transaction_id);
export const paidSum = (o) => (Array.isArray(o?.payments) ? o.payments.reduce((s, p) => s + Number(p.amount_kopecks), 0) : null);
export const refundedSum = (o) => (o?.refunds || []).reduce((s, x) => s + Number(x.amount_kopecks), 0);
export const refundAmount = (r) => Number(r.data?.refund?.amount_kopecks ?? NaN);
