import { readFileSync, writeFileSync } from 'fs';

const path = 'scripts/smoke.mjs';
let src = readFileSync(path, 'utf8');

function replaceAll(anchor, replacement) {
  if (!src.includes(anchor)) {
    console.error('ANCHOR NOT FOUND:\n' + anchor.slice(0, 200));
    process.exit(1);
  }
  src = src.split(anchor).join(replacement);
}

const cardsAnchor = `const paypalDeclineAccount = { accountEmail: 'no-money@decline.test' };`;
replaceAll(cardsAnchor, cardsAnchor + `
const DELIVERY = { region: 'moscow', city: 'Moscow', street: 'Tverskaya 1', postalCode: '125009' };`);

replaceAll(`body: { email: adminEmail, password: 'password123', role: 'admin' }`,
  `body: { email: adminEmail, password: 'password123', role: 'admin', region: 'moscow' }`);
replaceAll(`body: { email: customerEmail, password: 'password123' }`,
  `body: { email: customerEmail, password: 'password123', region: 'moscow' }`);
replaceAll("body: { email: `manager-${Date.now()}@example.com`, password: 'password123', role: 'manager' }",
  "body: { email: `manager-${Date.now()}@example.com`, password: 'password123', role: 'manager', region: 'moscow' }");
replaceAll("body: { email: `support-${Date.now()}@example.com`, password: 'password123', role: 'support' }",
  "body: { email: `support-${Date.now()}@example.com`, password: 'password123', role: 'support', region: 'moscow' }");

replaceAll(`call('POST', '/api/orders', { token: customer })`,
  `call('POST', '/api/orders', { token: customer, body: { deliveryAddress: DELIVERY } })`);
replaceAll(`body: { } }))`, `body: { deliveryAddress: DELIVERY } }))`);
replaceAll(`body: { promoCode: 'SALE20' } }))`, `body: { promoCode: 'SALE20', deliveryAddress: DELIVERY } }))`);
replaceAll(`body: { promoCode: 'GIMME5' } });`, `body: { promoCode: 'GIMME5', deliveryAddress: DELIVERY } });`);

writeFileSync(path, src);
console.log('smoke updated');
