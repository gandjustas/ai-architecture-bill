// Адаптер series-scenarios2.mjs для серии inklingdshsh-test-simple (API под /api, суммы в *_cents, ответы обёрнуты: {order}, {orders}, {product}, {products}, {refund}).
// Набор маршрутов одинаков на 00..10 (кроме добавленных по шагам: pay/capture 01, deliver 02, assemble 06, refund 10).
// Допущения (подробнее в series/inklingdshsh-test-simple/http-notes.md):
//  - GET /api/orders/:id в сервисе нет ни на одном шаге. Заказ читается из списка GET /api/orders под тем же пользователем;
//    если заказа в списке нет, адаптер возвращает синтетический 404 (запрос по id невозможен, видимость определяется списком).
//  - Регион доставки сервис берёт из адреса (часть до первой запятой), поэтому адрес "<регион>, ул. Первая, 1".
//  - Сборку (assemble) выставляет только admin, поэтому её делает adminA.
//  - Сумма возвратов по заказу (S32) в API не отдаётся: читается из таблицы refunds.
//  - 02-07: ответ отмены даёт только refund_code без суммы; способ берётся по префиксу кода (mock_refund_ = карта,
//    PAYPAL-RFND- = PayPal), сумма = сумма заказа (сервис на этих шагах возвращает заказ целиком).
export const regionName = (r) => r;
export const roleName = (r) => r;                 // buyer, admin, manager, support
export const buildStartUser = 'adminA';
const P = '/api';
const addr = (region) => `${region}, ул. Первая, 1`;

export const register = ({ req }, email, password, region) => req('POST', `${P}/auth/register`, null, { email, password, region });
export async function login({ req }, email, password) {
  const r = await req('POST', `${P}/auth/login`, null, { email, password });
  return { token: r.data?.token, id: r.data?.user?.id };
}
export const createProduct = ({ req }, tok, name, price, currency) => req('POST', `${P}/products`, tok, { name, price_cents: price, stock: 100, currency });
export const productIdOf = (r) => r.data?.product?.id;
export async function stock({ req }, id) { const r = await req('GET', `${P}/products`); return (r.data?.products || []).find((p) => p.id === id)?.stock; }
export async function clearCart({ req }, tok) {
  const r = await req('GET', `${P}/cart`, tok);
  for (const it of r.data?.items || []) await req('DELETE', `${P}/cart/${it.product_id}`, tok);
}
export const addToCart = ({ req }, tok, pid, qty) => req('POST', `${P}/cart`, tok, { product_id: pid, qty });
export const checkout = ({ req }, tok, { promo, region }) =>
  req('POST', `${P}/orders/checkout`, tok, { delivery_address: addr(region), ...(promo ? { promo_code: promo } : {}) });
// переименование поля суммы: total_cents -> total_kopecks (то, что читает скрипт)
const norm = (o) => (o ? { ...o, total_kopecks: o.total_cents } : null);
export const orderOf = (r) => norm(r.data?.order);

// Карта: один запрос. PayPal: создание заказа PayPal, затем захват по paypal_order_id (весь поток сервиса); результат — ответ захвата.
export async function pay({ req }, tok, id, amount, method) {
  if (method === 'card') return req('POST', `${P}/orders/${id}/pay`, tok, { method: 'card', card_number: '4111111111111111', amount_cents: amount });
  const c = await req('POST', `${P}/orders/${id}/pay`, tok, { method: 'paypal', amount_cents: amount });
  if (!(c.status >= 200 && c.status < 300) || !c.data?.paypal_order_id) return c;
  return req('POST', `${P}/orders/${id}/pay/capture`, tok, { paypal_order_id: c.data.paypal_order_id });
}

async function listOrders(req, tok) {
  const r = await req('GET', `${P}/orders`, tok);
  return { r, orders: Array.isArray(r.data?.orders) ? r.data.orders : [] };
}
export async function getOrder({ req }, tok, id) {
  const { r, orders } = await listOrders(req, tok);
  if (!(r.status >= 200 && r.status < 300)) return r;
  const o = orders.find((x) => x.id === id);
  return o ? { status: 200, data: { order: o } } : { status: 404, data: { adapter: 'order not in GET /api/orders (no GET /api/orders/:id in service)' } };
}
export async function listIds({ req }, tok) { return (await listOrders(req, tok)).orders.map((o) => o.id); }
export const cancel = ({ req }, tok, id, reason) => req('POST', `${P}/orders/${id}/cancel`, tok, reason === null ? {} : { reason });
export const deliver = ({ req }, tok, id) => req('POST', `${P}/orders/${id}/deliver`, tok);
export const buildStart = ({ req }, tok, id) => req('POST', `${P}/orders/${id}/assemble`, tok);
export const refund = ({ req }, tok, id, items, reason) =>
  req('POST', `${P}/orders/${id}/refund`, tok, { items: items.map(([product_id, qty]) => ({ product_id, qty })), reason });

// Поддержка видит платежи через GET /api/orders (сервис отдаёт поддержке только заказы с оплатой, с payments / payment_method).
export async function supportPayments({ req }, tok, id) {
  const { r, orders } = await listOrders(req, tok);
  return { status: r.status, visible: paymentsVisible(orders.find((x) => x.id === id)) };
}

const methodByCode = (code) => (String(code).startsWith('PAYPAL') ? 'paypal' : String(code).startsWith('mock_refund_') ? 'card' : 'unknown');
export function refundParts(resp, order) {
  const d = resp.data || {};
  if (d.refund) {                                    // частичный возврат (10)
    const r = d.refund;
    return (r.refunds || []).map((x) => ({ method: x.method, amount: Number(x.amount_cents), reason: r.reason }));
  }
  const o = d.order;
  if (!o) return [];
  if (Array.isArray(o.refunds)) return o.refunds.map((x) => ({ method: x.method, amount: Number(x.amount_cents), reason: o.refund_reason ?? undefined }));
  if (o.refund_code) return [{ method: methodByCode(o.refund_code), amount: Number(order?.total_kopecks), reason: o.refund_reason ?? undefined }];
  return [];
}
export const paidWithPaypal = (o, p) => o?.payment_method === 'paypal' || (o?.payments || []).some((x) => x.method === 'paypal') || p.data?.method === 'paypal';
export const paymentCurrency = (p, o) => p.data?.payment?.currency ?? p.data?.currency ?? (o?.payments || [])[0]?.currency;
export function paymentsVisible(o) { return Boolean(o) && ((Array.isArray(o.payments) && o.payments.length > 0) || Boolean(o.payment_method || o.transaction_code)); }
export const paidSum = (o) => (o?.paid_cents !== undefined ? Number(o.paid_cents)
  : Array.isArray(o?.payments) ? o.payments.filter((p) => p.status === 'success').reduce((s, p) => s + Number(p.amount_cents), 0) : null);
export function refundedSum(o, ctx, order) {
  try { return Number(ctx.sql(`SELECT coalesce(sum(amount_cents),0) FROM refunds WHERE order_id=${Number(order.id)}`)); } catch { return null; }
}
export const refundAmount = (r) => Number(r.data?.refund?.amount_cents ?? NaN);
