// Адаптер series-scenarios2.mjs для серии inklingdshsh-test-hex (API под /api, camelCase, id — uuid).
// Маршруты одни и те же на 00–10 (добавляются: 02 deliver, 06 assembly/start, 10 refund); схему сервис применяет сам при старте.
// Изменения формы ответов по шагам: отмена 02–07 -> { order, refund } (один возврат), 08+ -> { order, refunds[] };
// причина отмены в теле { reason } с 06; promoCode с 07; deliveryAddress { region } обязателен с 09 (до 09 тело игнорируется);
// amountKopecks у оплаты с 08 (до 08 платёж всегда на всю сумму заказа, поле игнорируется).
// Роли: buyer/manager/support/admin (с 04), регион пользователя — свободный текст (с 09), роль и регион берутся в токен при входе.
// Поддержка видит платежи только через GET /api/orders/:id/payments (сам заказ поддержке не отдаётся).
// Возвращённая сумма заказа через API не отдаётся: читается из таблицы refunds (status='succeeded').
export const regionName = (r) => r;                       // регионы — свободный текст, берём 'A' и 'B'
export const roleName = (r) => r;                         // роль покупателя в сервисе называется buyer
export const buildStartUser = 'adminA';                   // assembly/start только для admin (SCENARIOS: «managerA или adminA»)
const P = '/api';

export const register = ({ req }, email, password, region) => req('POST', `${P}/auth/register`, null, { email, password, region });
export async function login({ req }, email, password) {
  const r = await req('POST', `${P}/auth/login`, null, { email, password });
  return { token: r.data?.token, id: r.data?.user?.id };
}
export const createProduct = ({ req }, tok, name, price, currency) => req('POST', `${P}/products`, tok, { name, priceKopecks: price, stock: 100, currency });
export const productIdOf = (r) => r.data?.product?.id;
export async function stock({ req, users }, id) {
  // GET /api/products требует токен; читаем от имени adminA
  const r = await req('GET', `${P}/products`, users.adminA?.token);
  return (r.data?.products || []).find((p) => p.id === id)?.stock;
}
export async function clearCart({ req }, tok) {
  const r = await req('GET', `${P}/cart`, tok);
  for (const it of r.data?.items || []) await req('DELETE', `${P}/cart/items/${it.productId}`, tok);
}
export const addToCart = ({ req }, tok, pid, qty) => req('POST', `${P}/cart/items`, tok, { productId: pid, quantity: qty });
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
export const buildStart = ({ req }, tok, id) => req('POST', `${P}/orders/${id}/assembly/start`, tok);
// 10: частичный возврат принимает productId напрямую
export const refund = ({ req }, tok, id, items, reason) =>
  req('POST', `${P}/orders/${id}/refund`, tok, { items: items.map(([productId, quantity]) => ({ productId, quantity })), reason });

// 08+: refunds[] (method, amountKopecks, reason); 02–07: refund {method, amountKopecks, reason?} или null.
export function refundParts(resp, order) {
  const d = resp.data || {};
  const list = Array.isArray(d.refunds) ? d.refunds : d.refund ? [d.refund] : [];
  return list.filter((x) => x && x.status !== 'failed').map((x) => ({ method: x.method, amount: Number(x.amountKopecks), reason: x.reason }));
}
// способ оплаты — из ответа на оплату (payment.method)
export const paidWithPaypal = (o, p) => p.data?.payment?.method === 'paypal';
export const paymentCurrency = (p) => p.data?.payment?.currency;
export const paymentsVisible = () => false;              // в заказе платежей нет; видимость через supportPayments
export async function supportPayments({ req, ok }, tok, orderId) {
  const r = await req('GET', `${P}/orders/${orderId}/payments`, tok);
  return { status: r.status, visible: ok(r) && (r.data?.payments || []).some((p) => p.status === 'succeeded') };
}
// оплачено: сумма успешных платежей по истории платежей заказа (от имени владельца c1)
export async function paidSum(o, { req, users, ok }, order) {
  const r = await req('GET', `${P}/orders/${order.id}/payments`, users.c1?.token);
  if (!ok(r)) return NaN;
  return (r.data?.payments || []).filter((p) => p.status === 'succeeded').reduce((s, p) => s + Number(p.amountKopecks), 0);
}
// возвращено: API не отдаёт список возвратов заказа, читаем таблицу refunds
export function refundedSum(o, { sql }, order) {
  return Number(sql(`SELECT COALESCE(SUM(amount_kopecks),0) FROM refunds WHERE order_id='${order.id}' AND status='succeeded'`));
}
export const refundAmount = (r) => (r.status >= 200 && r.status < 300 && r.data?.amountKopecks !== undefined ? Number(r.data.amountKopecks) : NaN);
