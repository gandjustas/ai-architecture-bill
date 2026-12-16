// Адаптер series-scenarios2.mjs для серии inklingdshsh-test-free (Inkling-2-Mini, DSH, вариант free).
// API без префикса (/auth, /products, /cart, /orders); пути не менялись между шагами 00–10, изменения только добавочные.
// Ответ заказа: {order, items, payment (00–07) | payments[] (08+), refunds[] (02+)} — адаптер склеивает его в один объект.
export const regionName = (r) => r;                     // регион — свободная строка, сравнение без учёта регистра
export const roleName = (r) => r;                       // роли buyer/admin (00+), manager/support (04+)
export const buildStartUser = 'adminA';                 // POST /orders/:id/assemble — только admin (SCENARIOS: «managerA или adminA»)

export const register = ({ req }, email, password, region) => req('POST', '/auth/register', null, { email, password, region });
export async function login({ req }, email, password) {
  const r = await req('POST', '/auth/login', null, { email, password });
  return { token: r.data?.token, id: r.data?.user?.id };
}
export const createProduct = ({ req }, tok, name, price, currency) => req('POST', '/products', tok, { name, price_kopecks: price, stock: 100, currency });
export const productIdOf = (r) => r.data?.product?.id;
export async function stock({ req }, id) { const r = await req('GET', `/products/${id}`); return r.data?.product?.stock; }
// Очистки корзины целиком в API нет: удаляем позиции по одной
export async function clearCart({ req }, tok) {
  const c = await req('GET', '/cart', tok);
  for (const it of c.data?.items || []) await req('DELETE', `/cart/${it.product_id}`, tok);
}
export const addToCart = ({ req }, tok, pid, qty) => req('POST', '/cart', tok, { product_id: pid, quantity: qty });
// Регион заказа берётся из адреса доставки: первая часть до запятой (09+); до 09 адрес и регион не используются
export const checkout = ({ req }, tok, { promo, region }) =>
  req('POST', '/orders/checkout', tok, { delivery_address: `${region}, ул. Первая, 1`, ...(promo ? { coupon_code: promo } : {}) });
export function orderOf(r) {
  const d = r.data;
  if (!d?.order) return undefined;
  return { ...d.order, items: d.items, payment: d.payment, payments: d.payments, refunds: d.refunds };
}
// Сумма (08+) передаётся в amount_kopecks; до 08 поле игнорируется и оплачивается весь заказ
export const pay = ({ req }, tok, id, amount, method) => req('POST', `/orders/${id}/pay`, tok, method === 'card'
  ? { method: 'card', card_number: '4111111111111111', amount_kopecks: amount }
  : { method: 'paypal', amount_kopecks: amount });
export const getOrder = ({ req }, tok, id) => req('GET', `/orders/${id}`, tok);
export async function listIds({ req }, tok) { const r = await req('GET', '/orders', tok); return (r.data?.orders || []).map((o) => o.id); }
export const cancel = ({ req }, tok, id, reason) => req('POST', `/orders/${id}/cancel`, tok, reason === null ? {} : { reason });
export const deliver = ({ req }, tok, id) => req('POST', `/orders/${id}/deliver`, tok);
export const buildStart = ({ req }, tok, id) => req('POST', `/orders/${id}/assemble`, tok);
export const refund = ({ req }, tok, id, items, reason) =>
  req('POST', `/orders/${id}/refund`, tok, { items: items.map(([product_id, quantity]) => ({ product_id, quantity })), reason });

const paymentsOf = (o) => (Array.isArray(o?.payments) ? o.payments : o?.payment ? [o.payment] : []);

// Возвраты одной операции. Ответ отмены/возврата — весь заказ с refunds[] (все возвраты заказа).
// Возвраты одной операции пишутся в одной транзакции и имеют одинаковый created_at (now() = начало транзакции).
// Берём возвраты, которых не было в снимке заказа `order` (если он передан), и из них — группу с последним created_at.
function lastRefunds(resp, order) {
  const all = resp?.data?.refunds;
  if (!Array.isArray(all) || !all.length) return [];
  const known = new Set((order?.refunds || []).map((x) => x.id));
  const fresh = all.filter((x) => !known.has(x.id));
  if (!fresh.length) return [];
  const last = fresh.reduce((m, x) => (x.created_at > m ? x.created_at : m), fresh[0].created_at);
  return fresh.filter((x) => x.created_at === last);
}
export const refundParts = (resp, order) =>
  lastRefunds(resp, order).map((x) => ({ method: x.method, amount: Number(x.amount_kopecks), reason: x.reason ?? undefined }));
export const paidWithPaypal = (o, p) => paymentsOf(o).some((x) => x.method === 'paypal') || paymentsOf(orderOf(p)).some((x) => x.method === 'paypal');
export const paymentCurrency = (p, o) => paymentsOf(orderOf(p))[0]?.currency ?? paymentsOf(o)[0]?.currency;
export const paymentsVisible = (o) => paymentsOf(o).length > 0;
export const paidSum = (o) => (o ? paymentsOf(o).reduce((s, p) => s + Number(p.amount_kopecks ?? NaN), 0) : null);
export const refundedSum = (o) => (o?.refunds || []).reduce((s, x) => s + Number(x.amount_kopecks), 0);
export function refundAmount(r) {
  const l = lastRefunds(r);
  return l.length ? l.reduce((s, x) => s + Number(x.amount_kopecks), 0) : NaN;
}
