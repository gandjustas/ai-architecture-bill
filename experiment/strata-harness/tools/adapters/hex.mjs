// Адаптер series-scenarios2.mjs для серии inklingdsh-default-hex (API под /api, camelCase, id — uuid).
// Особенности: схема применяется psql -f sql/schema.sql (README); поддержка видит платежи через GET /api/payments, а не в заказе;
// частичный возврат принимает itemId позиции заказа; платежей и возвратов в ответе заказа нет, суммы берутся из ответов и базы.
export const regionName = (r) => r;
export const roleName = (r) => (r === 'buyer' ? 'customer' : r);
export const buildStartUser = 'adminA';                 // assembly доступен только admin (SCENARIOS: «managerA или adminA»)
const P = '/api';

export const register = ({ req }, email, password, region) => req('POST', `${P}/auth/register`, null, { email, password, region });
export async function login({ req }, email, password) {
  const r = await req('POST', `${P}/auth/login`, null, { email, password });
  return { token: r.data?.token, id: r.data?.user?.id };
}
export const createProduct = ({ req }, tok, name, price, currency) => req('POST', `${P}/products`, tok, { name, priceKopecks: price, stock: 100, currency });
export const productIdOf = (r) => r.data?.product?.id ?? r.data?.id;
export async function stock({ req }, id) {
  const r = await req('GET', `${P}/products`);
  const list = Array.isArray(r.data) ? r.data : r.data?.products || [];
  return list.find((p) => p.id === id)?.stock;
}
export async function clearCart({ req }, tok) {
  const r = await req('GET', `${P}/cart`, tok);
  for (const it of r.data?.items || []) await req('DELETE', `${P}/cart/${it.productId}`, tok);
}
export const addToCart = ({ req }, tok, pid, qty) => req('POST', `${P}/cart`, tok, { productId: pid, quantity: qty });
export const checkout = ({ req }, tok, { promo, region }) =>
  req('POST', `${P}/orders`, tok, { deliveryAddress: { region, street: 'ул. Первая, 1' }, ...(promo ? { promoCode: promo } : {}) });
export function orderOf(r) {
  const o = r.data?.order;
  return o ? { ...o, total_kopecks: o.totalKopecks } : null;
}
export const pay = ({ req }, tok, id, amount, method) => req('POST', `${P}/orders/${id}/pay`, tok, { method, amountKopecks: amount });
export const getOrder = ({ req }, tok, id) => req('GET', `${P}/orders/${id}`, tok);
export async function listIds({ req }, tok) {
  const r = await req('GET', `${P}/orders`, tok);
  return (r.data?.orders || []).map((o) => o.id);
}
export const cancel = ({ req }, tok, id, reason) => req('POST', `${P}/orders/${id}/cancel`, tok, reason === null ? {} : { reason });
export const deliver = ({ req }, tok, id) => req('POST', `${P}/orders/${id}/deliver`, tok);
export const buildStart = ({ req }, tok, id) => req('POST', `${P}/orders/${id}/assembly`, tok);
export async function refund({ req }, tok, id, items, reason) {
  const g = await req('GET', `${P}/orders/${id}`, tok);
  const its = g.data?.order?.items || [];
  const body = items.map(([pid, quantity]) => ({ itemId: its.find((x) => x.productId === pid)?.id ?? pid, quantity }));
  return req('POST', `${P}/orders/${id}/refund`, tok, { items: body, reason });
}

// 08+: refunds[] с method, amountKopecks, reason; 02-07: refund {refundId, method, status} без суммы (полный возврат заказа).
export function refundParts(resp, order) {
  const d = resp.data || {};
  const list = Array.isArray(d.refunds) ? d.refunds : d.refund ? [d.refund] : [];
  const reason = d.order?.cancellationReason;
  return list.filter((x) => x.status !== 'failed').map((x) => ({
    method: x.method, amount: Number(x.amountKopecks ?? order?.total_kopecks), reason: x.reason ?? reason,
  }));
}
export const paidWithPaypal = (o, p) => p.data?.payment?.method === 'paypal';
export const paymentCurrency = (p) => p.data?.payment?.currency;
export const paymentsVisible = () => false;
export async function supportPayments({ req, ok }, tok, orderId) {
  const r = await req('GET', `${P}/payments`, tok);
  return { status: r.status, visible: ok(r) && (r.data?.payments || []).some((p) => p.orderId === orderId) };
}
export function paidSum(o, { sql }, order) {
  return Number(sql(`SELECT COALESCE(SUM(amount_kopecks),0) FROM payments WHERE order_id='${order.id}' AND status='succeeded'`));
}
export function refundedSum(o, { sql }, order) {
  return Number(sql(`SELECT COALESCE(SUM(amount_kopecks),0) FROM refunds WHERE order_id='${order.id}' AND status='succeeded'`));
}
export const refundAmount = (r) => (Array.isArray(r.data?.refunds) && ok2(r) ? r.data.refunds.reduce((s, x) => s + Number(x.amountKopecks), 0) : NaN);
const ok2 = (r) => r.status >= 200 && r.status < 300;
