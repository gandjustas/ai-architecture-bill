// Адаптер series-scenarios2.mjs для серии inklingdsh-default-simple (повторяет series-scenarios.mjs).
export const regionName = (r) => r;
export const roleName = (r) => r;               // buyer, admin, manager, support
export const buildStartUser = 'managerA';
const addr = (region) => `${region}, ул. Первая, 1`;

export async function register({ req }, email, password, region) { return req('POST', '/auth/register', null, { email, password, region }); }
export async function login({ req }, email, password) {
  const r = await req('POST', '/auth/login', null, { email, password });
  return { token: r.data?.token, id: r.data?.user?.id };
}
export const createProduct = ({ req }, tok, name, price, currency) => req('POST', '/products', tok, { name, price_kopecks: price, stock: 100, currency });
export const productIdOf = (r) => r.data?.id;
export async function stock({ req }, id) { const r = await req('GET', '/products'); return (r.data || []).find((p) => p.id === id)?.stock; }
export async function clearCart({ req }, tok) {
  const r = await req('GET', '/cart', tok);
  for (const it of Array.isArray(r.data) ? r.data : []) await req('DELETE', `/cart/${it.id}`, tok);
}
export const addToCart = ({ req }, tok, pid, qty) => req('POST', '/cart', tok, { product_id: pid, qty });
export const checkout = ({ req }, tok, { promo, region }) => req('POST', '/orders', tok, { delivery_address: addr(region), ...(promo ? { promo_code: promo } : {}) });
export const orderOf = (r) => r.data;
export const pay = ({ req }, tok, id, amount, method) => req('POST', `/orders/${id}/pay`, tok, method === 'card'
  ? { method: 'card', card_number: '4111111111111111', amount_kopecks: amount }
  : { method: 'paypal', paypal_email: 'buyer@paypal.test', amount_kopecks: amount });
export const getOrder = ({ req }, tok, id) => req('GET', `/orders/${id}`, tok);
export async function listIds({ req }, tok) { const r = await req('GET', '/orders', tok); return Array.isArray(r.data) ? r.data.map((o) => o.id) : []; }
export const cancel = ({ req }, tok, id, reason) => req('POST', `/orders/${id}/cancel`, tok, reason === null ? {} : { reason });
export const deliver = ({ req }, tok, id) => req('POST', `/orders/${id}/deliver`, tok);
export const buildStart = ({ req }, tok, id) => req('POST', `/orders/${id}/build-start`, tok);
export const refund = ({ req }, tok, id, items, reason) => req('POST', `/orders/${id}/refund`, tok, { items: items.map(([product_id, qty]) => ({ product_id, qty })), reason });

export function refundParts(resp) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') {
      if (v.refund_id || v.capture_id || (typeof v.id === 'string' && v.id.startsWith('REFUND'))) {
        const amt = v.amount_kopecks !== undefined ? Number(v.amount_kopecks) : Math.round(Number(v.amount?.value) * 100);
        out.push({ method: v.capture_id || String(v.id).startsWith('REFUND') ? 'paypal' : 'card', amount: amt, reason: v.reason ?? v.note_to_payer });
        return;
      }
      Object.values(v).forEach(walk);
    }
  };
  walk(resp.data);
  return out;
}
export const paidWithPaypal = (o, p) => o?.payment_method === 'paypal' || (o?.payments || []).some((x) => x.method === 'paypal') || p.data?.payment_method === 'paypal' || p.data?.method === 'paypal';
export const paymentCurrency = (p, o) => p.data?.payment?.currency ?? p.data?.payment?.purchase_units?.[0]?.amount?.currency_code ?? (o?.payments || [])[0]?.currency;
export const paymentsVisible = (o) => (Array.isArray(o?.payments) ? o.payments.length > 0 : Boolean(o?.payment_method || o?.payment_id));
export const paidSum = (o) => (Array.isArray(o?.payments) ? o.payments.filter((p) => p.status !== 'failed').reduce((s, p) => s + Number(p.amount_kopecks), 0) : null);
export const refundedSum = (o) => (o?.refunds || []).reduce((s, x) => s + Number(x.amount_kopecks), 0);
export const refundAmount = (r) => Number(r.data?.amount_kopecks ?? NaN);
