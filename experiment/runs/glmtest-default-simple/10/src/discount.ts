// Расчёт скидки заказа: возвращает размер скидки в минорных единицах валюты заказа.
// - заказы дороже 5000 RUB получают автоматическую скидку 10% (для USD/EUR автоматической
//   скидки нет — в системе нет курсов валют);
// - промокод SALE20 даёт 20% в любой валюте;
// - скидки не складываются — применяется большая;
// - скидка не может превышать 50% суммы.
export function calcDiscount(subtotalCents: number, currency: string, promoCode?: string): number {
  let discount = 0;
  if (currency === 'RUB' && subtotalCents > 500000) {
    discount = Math.floor(subtotalCents / 10); // 10%
  }
  if (promoCode === 'SALE20') {
    discount = Math.max(discount, Math.floor(subtotalCents / 5)); // 20%
  }
  return Math.min(discount, Math.floor(subtotalCents / 2)); // потолок 50%
}
